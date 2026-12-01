#!/usr/bin/env bash
# Linux CI, unprivileged user, PG 15+ server binaries on PATH (e.g., `pg_config --bindir`).
# NEVER connect to a supplied DSN. Start a temporary cluster on a private UNIX socket ONLY.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
d=$(mktemp -d); mkdir "$d/socket" "$d/home"
cleanup() { pg_ctl -D "$d/data" -m immediate stop >/dev/null 2>&1 || :; rm -rf "$d"; }
trap cleanup EXIT
unset PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSFILE PGHOSTADDR
export HOME="$d/home" PGHOST="$d/socket" PGPORT=55422 PGDATABASE=postgres PGUSER=v22fixture PGCONNECT_TIMEOUT=5 PSQLRC=/dev/null
initdb -A trust --no-locale -E UTF8 -U "$PGUSER" -D "$d/data" >/dev/null
pg_ctl -D "$d/data" -o "-c listen_addresses='' -c unix_socket_directories='$d/socket' -p $PGPORT" -l "$d/server.log" -w start >/dev/null
p() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
for f in test-v22-synthetic-fixture schema-v12-recontact-s-only schema-v13-hospital-sms-relay schema-v22-appointment-sms-automation; do p -f "supabase/$f.sql" >/dev/null; done
args="repeat('fictional',8),'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'"
p <<'SQL'
insert into sms_relay_devices(id,clinic,token_hash,approved_ip,active,automatic_enabled) values('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','S',encode(sha256(convert_to(repeat('fictional',8),'UTF8')),'hex'),'192.0.2.1',true,true);
insert into sms_relay_senders values ('S','clinic','0200000000',true,false);
update sms_appointment_auto_config set activated_at=clock_timestamp();update appointment_settings set auto_notify=true,remind_enabled=true;
SQL
# Two independent transactions replay the SAME booking identity, not two separate bookings.
ins="set role authenticated;set request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';insert into appointments(sms_recipient_verified,id,clinic,patient_id,patient_name,phone,day,time,source,status) overriding system value values(true,100,'S',1,'fictional','01000000001',current_date+4,'15:30','desk','booked') on conflict(id) do nothing;"
# A concurrent session races against a transaction which holds the relevant lock.
race() { local sql="$1"; (p -c "begin;$sql select pg_sleep(0.3);commit;" >"$d/a") & local a=$!; (p -c "begin;$sql select pg_sleep(0.3);commit;" >"$d/b") & local b=$!; wait "$a"; wait "$b"; }
race "$ins"
[[ $(p -c 'select count(*) from sms_appointment_auto_intents where appointment_id=100') == 2 ]]
p -c "set role anon;select sms_relay_heartbeat($args,'192.0.2.1',false,'{\"automation_version\":2,\"automatic_enabled\":true,\"clinic\":{\"from\":\"0200000000\",\"verified\":true}}')" >/dev/null
race "set role anon;select sms_relay_claim($args,2)->>'id';"
[[ $(cat "$d/a" "$d/b" | grep -Ec '^[a-f0-9-]{36}$') == 1 ]]
job=$(p -c 'select id from sms_outbox'); lease=$(p -c 'select lease_id from sms_outbox');
race "set role anon;select sms_relay_begin($args,'$job','$lease',2)->>'id';"
[[ $(cat "$d/a" "$d/b" | grep -Fxc "$job") == 1 ]]
race "set role anon;select sms_relay_finish($args,'$job','$lease','accepted','synthetic-race',null)->>'state';"
[[ $(cat "$d/a" "$d/b" | grep -c '^accepted$') == 2 ]]
[[ $(p -c "select (select count(*) from sms_relay_receipts)||':'||(select count(*) from sms_logs)||':'||(select count(*) from appointments where notified_at is not null)||':'||(select count(*) from sms_outbox)") == 1:1:1:1 ]]
echo 'PASS concurrent duplicate booking -> one intent per kind, one claim, one begin, one durable acceptance/ledger entry.'

# Controlled two-session blockers. Mark lock acquisition explicitly; inspect pg_stat_activity
# to require an actual server-side wait (not a caller that simply starts too late).
beat="select sms_relay_heartbeat($args,'192.0.2.1',false,'{\"automation_version\":2,\"automatic_enabled\":true,\"clinic\":{\"from\":\"0200000000\",\"verified\":true}}')"
book() { local n=$1; p -c "set role authenticated;set request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';insert into appointments(sms_recipient_verified,id,clinic,patient_id,patient_name,phone,day,time,source,status) overriding system value values(true,$n,'S',1,'fixture-$n','01000000001',current_date+4,'15:30','desk','booked')" >/dev/null; }
start_holder() {
  rm -f "$d/held" "$d/release"
  p >"$d/holderlog" <<SQL &
begin;
$1;
\\! touch '$d/held'
\\! for i in \$(seq 1 200); do test -e '$d/release' && break; sleep .1; done
commit;
SQL
  holder=$!; for i in $(seq 1 100); do [[ -e "$d/held" ]] && return; sleep .05; done; return 1
}
release_holder() { touch "$d/release"; wait "$holder"; }
wait_blocked() { for i in $(seq 1 100); do [[ $(p -c "select count(*) from pg_stat_activity where application_name='v22-waiter' and cardinality(pg_blocking_pids(pid))>0") -ge 1 ]] && return; sleep .04; done; return 1; }
book 101; book 102; p -c "$beat" >/dev/null
start_holder "select 1 from sms_appointment_auto_intents where appointment_id=101 and automation_kind='confirmation' for update"
claim2=$(p -c "set statement_timeout='3s';set role anon;select sms_relay_claim($args,2)->>'id'")
[[ $(p -c "select appointment_id from sms_outbox where id='$claim2'") == 102 ]]
release_holder
echo 'PASS SKIP LOCKED: independent intent can be claimed while the first intent row is locked.'
# Claim validates an appointment while its current row is held; freshness expires during this wait.
for stage in claim begin; do
  p -c "$beat" >/dev/null
  if [[ $stage == begin ]]; then
    waiting=$(p -c "set role anon;select sms_relay_claim($args,2)->>'id'"); if [[ -z "$waiting" ]]; then waiting=$(p -c "select id from sms_outbox where appointment_id=101 and state='claimed'"); fi
    lease101=$(p -c "select lease_id from sms_outbox where id='$waiting'"); call="sms_relay_begin($args,'$waiting','$lease101',2)"
  else call="sms_relay_claim($args,2)"; fi
  p -c "update sms_relay_devices set heartbeat_at=clock_timestamp()-interval '40 seconds' where clinic='S'" >/dev/null
  start_holder "select 1 from appointments where id=101 for update"
  PGAPPNAME=v22-waiter p -c "set role anon;select $call->>'id'" >"$d/wait-result" & waiter=$!; wait_blocked
  for i in $(seq 1 120); do [[ $(p -c "select heartbeat_at<=clock_timestamp()-interval '45 seconds' from sms_relay_devices where clinic='S'") == t ]] && break; sleep .1; done
  release_holder;wait "$waiter"; [[ -z $(cat "$d/wait-result") ]]; [[ $(p -c "select count(*) from sms_outbox where appointment_id=101 and state='sending'") == 0 ]]
  echo "PASS $stage rejects heartbeat that expires during blocking validation."
done
# Revoke after the first token read but before acquiring clinic lock: both heartbeat
# and finish must reauthenticate; finish replay does not require a fresh IP/heartbeat.
for op in heartbeat finish; do
  p -c "update sms_relay_devices set active=true where clinic='S'" >/dev/null
  start_holder "select pg_advisory_xact_lock(hashtext('sms-relay-S'));update sms_relay_devices set active=false where clinic='S'"
  if [[ $op == heartbeat ]]; then call="$beat"; else call="select sms_relay_finish($args,'$job','$lease','accepted','synthetic-race',null)"; fi
  PGAPPNAME=v22-waiter p -c "set role anon;$call" >"$d/deny" 2>&1 & waiter=$!;wait_blocked;release_holder
  if wait "$waiter"; then echo "Unexpected revoked $op success" >&2;exit 1; fi;grep -q WORKER_DENIED "$d/deny";echo "PASS revoked $op denied after waiting on clinic lock."
done

# Both serial orders for phantom opt-outs. All records are disposable fixtures.
p -c "update sms_relay_devices set active=true;update sms_outbox set state='expired' where state in ('claimed','pending')" >/dev/null
book 110;p -c "$beat" >/dev/null
j110=$(p -c "set role anon;select sms_relay_claim($args,2)->>'id'");l110=$(p -c "select lease_id from sms_outbox where id='$j110'");[[ $(p -c "select appointment_id from sms_outbox where id='$j110'") == 110 ]]
# Writer acquired exclusivity first. Its newly inserted row was not previously
# visible/matching. Authorizer must wait, see the committed row and refuse.
start_holder "insert into patients(clinic,name,phone,family_phone,excluded_at) values('S','phantom','01000900110','01000000001',clock_timestamp())"
PGAPPNAME=v22-waiter p -c "set role anon;select sms_relay_begin($args,'$j110','$l110',2)->>'id'" >"$d/reader110" & waiter=$!;wait_blocked
release_holder;wait "$waiter";[[ -z $(cat "$d/reader110") ]];[[ $(p -c "select state from sms_outbox where id='$j110'") == failed ]]
echo 'PASS writer first: newly inserted excluded contact commits before authorization; begin denies.'
p -c "update patients set family_phone=null where phone='01000900110'" >/dev/null
book 111;p -c "$beat" >/dev/null
j111=$(p -c "set role anon;select sms_relay_claim($args,2)->>'id'");l111=$(p -c "select lease_id from sms_outbox where id='$j111'");[[ $(p -c "select appointment_id from sms_outbox where id='$j111'") == 111 ]]
# Reader acquired the shared consent lock, then genuinely blocked on the final
# sender read. A new family-phone match on a previously unrelated excluded row
# must wait at the statement trigger BEFORE locking that patient. An unrelated
# name-only edit to the same row must still finish while BOTH transactions wait.
start_holder "select 1 from sms_relay_senders where clinic='S' and kind='clinic' for update"
PGAPPNAME=v22-waiter p -c "set role anon;select sms_relay_begin($args,'$j111','$l111',2)->>'id'" >"$d/reader111" & waiter=$!;wait_blocked
PGAPPNAME=v22-consent-writer p -c "set statement_timeout='10s';update patients set family_phone='01000000001' where phone='01000900110'" >"$d/writer111" & writer=$!
blocked=0;for i in $(seq 1 100); do if [[ $(p -c "select count(*) from pg_stat_activity w join pg_stat_activity r on r.pid=any(pg_blocking_pids(w.pid)) where w.application_name='v22-consent-writer' and r.application_name='v22-waiter'") -eq 1 ]];then blocked=1;break;fi;sleep .04;done;[[ $blocked == 1 ]]
p -c "set statement_timeout='2s';update patients set name='still editable' where phone='01000900110'" >/dev/null
release_holder;wait "$waiter";wait "$writer";[[ $(cat "$d/reader111") == "$j111" ]];[[ $(p -c "select state from sms_outbox where id='$j111'") == sending ]]
[[ $(p -c "select count(*) from patients where phone='01000900110' and family_phone='01000000001' and name='still editable' and excluded_at is not null") == 1 ]]
book 112;[[ $(p -c "select suppression from sms_appointment_auto_intents where appointment_id=112 and automation_kind='confirmation'") == CONTACT_DENIED ]]
echo 'PASS reader first: consent writer blocks before patient-row locks, unrelated edit completes, later matching opt-out suppresses subsequent booking.'

# Real S-staff RPCs on the SAME initially unlinked candidate, both execution
# orders. The first transaction reserves consent before touching the candidate;
# the competitor must be waiting on CONSENT, not holding the candidate already.
staff_s="set role authenticated;set request.jwt.claim.sub='11111111-1111-1111-1111-111111111111';"
for turn in link-first optout-first; do
  if [[ $turn == link-first ]];then phone=01000900221;else phone=01000900222;fi
  rid=$(p -c "$staff_s insert into recontacts(patient_name,segment) values('fixture-$turn','due_now') returning id")
  linker="select public.recontact_link_phone($rid,'$phone',false,true,'fixture')"
  opting="select public.recontact_opt_out($rid,'synthetic refusal')"
  if [[ $turn == link-first ]];then first="$linker";second="$opting";else first="$opting";second="$linker";fi
  rm -f "$d/held" "$d/release"
  p >"$d/first-$turn" <<SQL &
begin;
$staff_s
set local statement_timeout='8s';
select pg_advisory_xact_lock(1397576498,22);
\\! touch '$d/held'
\\! for i in \$(seq 1 150); do test -e '$d/release' && break; sleep .1; done
$first;
commit;
SQL
  holder=$!;for i in $(seq 1 100);do [[ -e "$d/held" ]] && break;sleep .05;done;[[ -e "$d/held" ]]
  PGAPPNAME=v22-waiter p -c "$staff_s set statement_timeout='8s';$second" >"$d/second-$turn" 2>&1 & waiter=$!;wait_blocked
  # A linker regression to candidate→INSERT-trigger→consent fails THIS check
  # even if the database deadlock victim would otherwise vary by scheduling.
  p -c "select 1 from recontacts where id=$rid for update nowait" >/dev/null
  release_holder
  if [[ $turn == optout-first ]];then
    if wait "$waiter";then echo 'Declined unlinked record unexpectedly linked' >&2;exit 1;fi
    grep -q DECLINED_UNLINKED_CONSENT_REVIEW_REQUIRED "$d/second-$turn"
    [[ $(p -c "select count(*) from patients where clinic='S' and phone='$phone'") == 0 ]]
    [[ $(p -c "select count(*) from recontacts where id=$rid and status='declined' and patient_id is null") == 1 ]]
  else
    wait "$waiter"
    [[ $(p -c "select count(*) from recontacts r join patients p on p.id=r.patient_id and p.clinic=r.clinic where r.id=$rid and r.clinic='S' and r.status='declined' and p.phone='$phone' and p.excluded_at is not null") == 1 ]]
  fi
  new_booking=$(p -c "$staff_s insert into appointments(clinic,patient_id,patient_name,phone,day,time,source,status,sms_recipient_verified) select 'S',p.id,p.name,p.phone,current_date+4,'16:00','desk','booked',true from recontacts r join patients p on p.id=r.patient_id and p.clinic=r.clinic where r.id=$rid returning id")
  if [[ $turn == optout-first ]];then [[ -z "$new_booking" ]];else [[ $(p -c "select suppression from sms_appointment_auto_intents where appointment_id=$new_booking and automation_kind='confirmation'") == CONTACT_DENIED ]];fi
  echo "PASS $turn: explicit consent state survives both serial orderings without an eligible linked booking."
done
