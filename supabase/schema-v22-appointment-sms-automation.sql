-- V22: requires deployed V13. Do NOT reapply V13 after V22 (it replaces worker RPCs).
-- No schedules, history scan, provider calls, enrollment or activation in this migration.
begin;
-- V13 and cooperating public RPCs expect a trusted DDL namespace. Abort, do not
-- silently change the privileges of an entire application to install this feature.
do $$begin if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) x(r) where has_schema_privilege(r,'public','CREATE')) then raise exception 'SMS_UNTRUSTED_PUBLIC_SCHEMA_CREATE';end if;end$$;
-- Metadata-only constant default on PostgreSQL 15+: no UPDATE/backfill of old rows.
-- Client protocol marker, NOT authentication or proof of patient identity. Only
-- an INSERT from a recipient-validating client may capture a candidate.
alter table public.appointments add column if not exists sms_recipient_verified boolean not null default false;
alter table public.sms_relay_devices
 add column if not exists automatic_enabled boolean not null default false, -- owner only
 add column if not exists automation_version int not null default 0,
 add column if not exists worker_auto_ready boolean not null default false,
 add column if not exists worker_auto_from text;
create table if not exists public.sms_appointment_auto_config(
 clinic text primary key check(clinic in ('S','N')), activated_at timestamptz
);
insert into public.sms_appointment_auto_config(clinic) values('S'),('N') on conflict do nothing;
-- No FK to appointments: deletion must not erase a prior send or its uniqueness.
-- id is also the ONLY allowed job id for this intent. It is not a job until JIT claim.
create table if not exists public.sms_appointment_auto_intents(
 clinic text not null references public.sms_appointment_auto_config, appointment_id bigint not null,
 automation_kind text not null check(automation_kind in ('confirmation','reminder')),
 id uuid not null unique default gen_random_uuid(), actor uuid not null,
 activated_at timestamptz not null, captured_at timestamptz not null,
 due_at timestamptz not null, expires_at timestamptz not null, snapshot jsonb not null,
 to_phone text not null, from_phone text, body text, suppression text, bound boolean not null default false,
 primary key(clinic,appointment_id,automation_kind)
);
create index if not exists sms_appointment_auto_due on public.sms_appointment_auto_intents(clinic,due_at,id) where not bound and suppression is null;
alter table public.sms_appointment_auto_config enable row level security;
alter table public.sms_appointment_auto_intents enable row level security;
revoke all on public.sms_appointment_auto_config,public.sms_appointment_auto_intents from public,anon,authenticated,service_role;
create unique index if not exists sms_outbox_auto_identity on public.sms_outbox(clinic,appointment_id,purpose)
 where purpose in ('appointment_confirmation','appointment_reminder');
create or replace function public.sms_private_auto_snapshot(a public.appointments) returns jsonb language sql stable set timezone='UTC' set search_path=pg_catalog,pg_temp as $$
 select to_jsonb(a)-array['notified_at','notify_note','remind_sent_at','remind_note','updated_at'];$$;
-- Render the app's eight supported placeholders (name last; never interpret substituted patient text).
-- Same read-only defaults as lib/appointments.ts:getSettings. Never rewrite custom settings.
create or replace function public.sms_private_auto_template(raw text,k text) returns text language sql immutable set search_path=pg_catalog,pg_temp as $$
 select case when coalesce(btrim(raw),'')='' or (raw not like '%{날짜}%' and raw not like '%{월}%') or raw not like '%{시간}%' or (k='confirmation' and raw in (
 '{이름}님, {병원} 예약 안내드립니다. {날짜} {시간}에 뵙겠습니다. 변경이 필요하시면 전화 주세요.',
 '안녕하세요. {병원}입니다. {이름}님 {날짜} {시간}에 뵙겠습니다. 변동사항 있으면 전화 부탁드립니다.',
 '안녕하세요. {병원}입니다. {이름}님 {날짜} {시간}에 뵙겠습니다. 변동사항 있으면 전화 부탁드립니다. {전화번호}.'
 )) then case when k='confirmation' then '{이름}님, {병원}입니다. {날짜} {시간} 예약 확인되었습니다. 변경 사항 있으면 {전화번호}로 연락 주세요. 병원에서 뵙겠습니다^^' else '{이름}님, {병원}입니다. 내일 {날짜} {시간} 예약입니다. 변경 사항 있으면 {전화번호}로 연락 주세요. 병원에서 뵙겠습니다^^' end else raw end;$$;
create or replace function public.sms_private_auto_body(template text,a public.appointments) returns text language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare m text:=extract(month from a.day)::int::text; d text:=extract(day from a.day)::int::text;
 w text:=substr('일월화수목금토',1+extract(dow from a.day)::int,1)||'요일'; h int; mi int; t text; b text:=template;
begin
 if a.time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or length(b)>2000 or b not like '%{시간}%' or (b not like '%{날짜}%' and b not like '%{월}%') then return null; end if;
 h:=split_part(a.time,':',1)::int;mi:=split_part(a.time,':',2)::int;t:=((h+11)%12+1)::text||'시'||case when mi>0 then ' '||mi||'분' else '' end;
 b:=replace(replace(replace(replace(b,'{병원}','노원다담한의원'),'{전화번호}','02-949-3900'),'{날짜}',m||'월 '||d||'일 '||w),'{시간}',t);
 return replace(replace(replace(replace(b,'{월}',m),'{일}',d),'{요일}',w),'{이름}',a.patient_name);
end$$;
create or replace function public.sms_private_auto_bytes(body text) returns int language sql immutable set search_path=pg_catalog,pg_temp as $$
 select coalesce(sum(case when ascii(ch)<128 then 1 else 2 end),0)::int from regexp_split_to_table(body,'') ch;$$;
-- Consent lock namespace (two integers; disjoint from V13 single-bigint clinic keys).
-- A statement can introduce a previously unmatched primary/family phone, so locking
-- just the current matching rows is insufficient. Statement triggers run before
-- patient row locks. Neither unrelated column edits nor legacy manual RPCs take
-- this shared/exclusive lock. NEVER take it after a clinic/business row lock in
-- a compound transaction that intends to change consent.
create or replace function public.sms_private_auto_consent_write() returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
 if TG_RELID<>'public.patients'::regclass or TG_LEVEL<>'STATEMENT' or TG_WHEN<>'BEFORE' then raise exception 'INVALID_CONSENT_TRIGGER';end if;
 perform pg_advisory_xact_lock(1397576498,22);return null;
end$$;
create or replace trigger sms_v22_consent_membership before insert or delete on public.patients for each statement execute function public.sms_private_auto_consent_write();
create or replace trigger sms_v22_consent_fields before update of id,clinic,phone,family_phone,excluded_at on public.patients for each statement execute function public.sms_private_auto_consent_write();

create or replace function public.recontact_link_phone(
  p_id bigint, p_phone text, p_accept_different_name boolean default false,
  p_allow_create boolean default false, p_staff text default ''
) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_clinic text := public.current_clinic();
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_candidate public.recontacts%rowtype;
  v_patient public.patients%rowtype;
begin
  if v_clinic is null or v_clinic <> 'S' then
    raise exception 'CLINIC_REQUIRED' using errcode = '42501';
  end if;
  -- Create-capable linking can reach the patients INSERT statement trigger.
  -- Reserve consent first, even when this particular call will find a match.
  if p_allow_create is true then perform pg_catalog.pg_advisory_xact_lock(1397576498,22);end if;
  -- Lock/verify BEFORE any possible patient creation.
  select r.* into v_candidate from public.recontacts r
  where r.id = p_id and r.clinic = v_clinic for update;
  if not found then raise exception 'RECONTACT_NOT_FOUND' using errcode = 'P0002'; end if;
  -- A declined, unlinked candidate has no verified patient identity. Do not look
  -- up by number/name, create a patient or transfer the opt-out to a guessed person.
  if v_candidate.status='declined' and v_candidate.patient_id is null then
    raise exception 'DECLINED_UNLINKED_CONSENT_REVIEW_REQUIRED' using errcode='23514',
      hint='미연결 수신 거부 건입니다. 직원이 본인과 연락 동의를 직접 확인하고 상태를 명시적으로 처리한 후 연결하세요.';
  end if;
  if v_phone !~ '^01[016789][0-9]{7,8}$' then
    raise exception 'INVALID_MOBILE' using errcode = '22023';
  end if;
  -- Normalize for matching too, without rewriting any existing phone/name.
  -- A legacy formatted-phone collision is ambiguous, so abort instead of picking one.
  begin
    select p.* into strict v_patient from public.patients p
    where p.clinic = v_clinic and regexp_replace(p.phone, '[^0-9]', '', 'g') = v_phone
    for update;
  exception
    when no_data_found then v_patient := null;
    when too_many_rows then raise exception 'AMBIGUOUS_PHONE' using errcode = '23505';
  end;
  if v_patient.id is null then
    if v_candidate.patient_id is not null then
      raise exception 'ALREADY_LINKED' using errcode = '23514';
    end if;
    if p_allow_create is not true then raise exception 'PATIENT_MISSING' using errcode = 'P0002'; end if;
    -- Only V2 + V6 fields. No V9 source/source_note dependency.
    insert into public.patients (name, phone, condition, memo, clinic)
    values (v_candidate.patient_name, v_phone, 'general', v_candidate.memo, v_clinic)
    on conflict (clinic, phone) do nothing returning * into v_patient;
    if not found then
      select p.* into v_patient from public.patients p
      where p.clinic = v_clinic and p.phone = v_phone for update;
      if not found then raise exception 'PATIENT_MISSING' using errcode = 'P0002'; end if;
    end if;
  end if;
  if v_candidate.patient_id is not null and v_candidate.patient_id <> v_patient.id then
    raise exception 'ALREADY_LINKED' using errcode = '23514';
  end if;
  if btrim(v_patient.name) is distinct from btrim(v_candidate.patient_name)
     and p_accept_different_name is not true then
    raise exception 'NAME_MISMATCH' using errcode = '23514', detail = to_jsonb(v_patient)::text;
  end if;
  -- The patient row lock serializes simultaneous links from different candidates.
  if exists (select 1 from public.recontacts r
      where r.clinic = v_clinic and r.patient_id = v_patient.id and r.id <> v_candidate.id
        and r.status in ('todo','sent','replied')) then
    raise exception 'ACTIVE_RECONTACT_EXISTS' using errcode = '23505';
  end if;
  update public.recontacts r set patient_id = v_patient.id, staff_name = coalesce(p_staff, '')
  where r.id = v_candidate.id and r.clinic = v_clinic returning r.* into v_candidate;
  if not found then raise exception 'RECONTACT_NOT_FOUND' using errcode = 'P0002'; end if;
  return jsonb_build_object('patient', to_jsonb(v_patient), 'recontact', to_jsonb(v_candidate));
end $$;

create or replace function public.recontact_opt_out(
  p_id bigint, p_reason text default '재진콜 연락 제외'
) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_clinic text := public.current_clinic();
  v_candidate public.recontacts%rowtype;
begin
  if v_clinic is null or v_clinic <> 'S' then
    raise exception 'CLINIC_REQUIRED' using errcode = '42501';
  end if;
  -- V22: take the same exclusive lock as the patients statement trigger BEFORE
  -- reserving this candidate row. Body, security invoker, ACL and all clinic checks unchanged.
  perform pg_catalog.pg_advisory_xact_lock(1397576498,22);
  select r.* into v_candidate from public.recontacts r
  where r.id = p_id and r.clinic = v_clinic for update;
  if not found then raise exception 'RECONTACT_NOT_FOUND' using errcode = 'P0002'; end if;
  if v_candidate.patient_id is not null then
    update public.patients p set excluded_at = clock_timestamp(),
      excluded_reason = coalesce(nullif(btrim(p_reason), ''), '재진콜 연락 제외')
    where p.id = v_candidate.patient_id and p.clinic = v_clinic;
    if not found then raise exception 'PATIENT_CLINIC_MISMATCH' using errcode = '23514'; end if;
    update public.recontacts r set status = 'declined'
    where r.clinic = v_clinic and r.patient_id = v_candidate.patient_id
      and r.status in ('todo','sent','replied');
  end if;
  -- The selected candidate is declined even if it was unlinked or already inactive.
  update public.recontacts r set status = 'declined' where r.id = p_id and r.clinic = v_clinic;
  if not found then raise exception 'RECONTACT_NOT_FOUND' using errcode = 'P0002'; end if;
end $$;


-- Never link by name. A known exclusion for the appointment phone (even on an unlinked
-- appointment) or a missing/excluded linked patient blocks; cross-clinic data never participates.
create or replace function public.sms_private_auto_contact_ok(a public.appointments,phone_digits text) returns boolean language plpgsql set search_path=pg_catalog,pg_temp as $$
declare p public.patients; linked boolean:=a.patient_id is null;
begin
 if phone_digits !~ '^(010[0-9]{8}|01[16789][0-9]{7,8})$' or coalesce(a.phone,'') !~ '^[0-9 ()-]+$' then return false; end if;
 for p in select x.* from public.patients x where x.clinic=a.clinic and (x.id=a.patient_id or
   regexp_replace(x.phone,'[^0-9]','','g')=phone_digits or regexp_replace(x.family_phone,'[^0-9]','','g')=phone_digits) order by x.id loop
   if p.excluded_at is not null then return false; end if;
   if p.id=a.patient_id then linked:=true; end if;
 end loop;
 return linked;
end$$;
create or replace function public.sms_private_auto_capture() returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t timestamptz:=clock_timestamp(); act timestamptz; apptime timestamptz; due timestamptz; k text; phone_digits text:=regexp_replace(coalesce(new.phone,''),'[^0-9]','','g'); sender text; b text; s public.appointment_settings; reason text;
begin
 if TG_RELID<>'public.appointments'::regclass or TG_OP<>'INSERT' then raise exception 'INVALID_TRIGGER'; end if;
 if new.sms_recipient_verified is not true or auth.uid() is null or public.current_clinic() is distinct from new.clinic or new.source not in ('desk','happycall','ledger') or new.naver_key is not null or new.status<>'booked' or new.time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return new; end if;
 select activated_at into act from public.sms_appointment_auto_config where clinic=new.clinic for share;
 if act is null or t<act or new.created_at<act or new.created_at>t then return new; end if;
 apptime:=(new.day+new.time::time) at time zone 'Asia/Seoul'; if apptime<=t then return new; end if;
 select * into s from public.appointment_settings where clinic=new.clinic for share;
 if not found or not (s.auto_notify or s.remind_enabled) then return new; end if;
 select from_phone into sender from public.sms_relay_senders where clinic=new.clinic and kind='clinic' and enabled for share;
 if not public.sms_private_auto_contact_ok(new,phone_digits) then reason:='CONTACT_DENIED'; elsif sender is null then reason:='SENDER_NOT_CONFIGURED'; end if;
 foreach k in array array['confirmation','reminder'] loop
   if k='confirmation' then
     if not s.auto_notify or new.notified_at is not null then continue; end if;
     due:=t;b:=public.sms_private_auto_body(public.sms_private_auto_template(s.notify_body,'confirmation'),new);
   else
     due:=((new.day-1)+time '17:00') at time zone 'Asia/Seoul';
     if not s.remind_enabled or new.remind_sent_at is not null or due<t then continue; end if;
     b:=public.sms_private_auto_body(public.sms_private_auto_template(s.remind_body,'reminder'),new);
   end if;
   insert into public.sms_appointment_auto_intents(clinic,appointment_id,automation_kind,actor,activated_at,captured_at,due_at,expires_at,snapshot,to_phone,from_phone,body,suppression)
   values(new.clinic,new.id,k,auth.uid(),act,t,due,least(apptime,due+case when k='confirmation' then interval '10 minutes' else interval '30 minutes' end),public.sms_private_auto_snapshot(new),phone_digits,sender,b,
     coalesce(reason,case when b is null or public.sms_private_auto_bytes(b) not between 1 and 2000 then 'INVALID_TEMPLATE' end))
   on conflict(clinic,appointment_id,automation_kind) do nothing;
 end loop;return new;
end$$;
create or replace trigger sms_v22_booking_insert after insert on public.appointments for each row execute function public.sms_private_auto_capture();
-- Exactly the same token/IP/lease policy for manual jobs as V13. Auto also requires
-- this individual device's owner opt-in AND matching locally verified clinic sender.
create or replace function public.sms_private_auto_ready(d public.sms_relay_devices) returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
 select coalesce(d.active and d.automatic_enabled and d.worker_auto_ready and d.automation_version=2 and nullif(btrim(d.approved_ip),'') is not null and d.public_ip=d.approved_ip and d.heartbeat_at>clock_timestamp()-interval '45 seconds' and exists(select 1 from public.sms_relay_senders s where s.clinic=d.clinic and s.kind='clinic' and s.from_phone=d.worker_auto_from and s.enabled and s.verified),false);$$;
create or replace function public.sms_relay_heartbeat(p_token text,p_device_id uuid,p_public_ip text,p_enabled boolean,p_sender_status jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id); s public.sms_relay_senders; k text; v2 boolean:=coalesce(p_sender_status->'automation_version'='2'::jsonb,false);
begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));
 d:=public.sms_private_auto_lock_worker(p_token,p_device_id,d.clinic);
 -- IP is worker-reported. This equality is an enrollment gate, not ingress attestation.
 if length(coalesce(p_public_ip,''))>64 then raise exception 'INVALID_IP';end if;
 for k in select jsonb_object_keys(p_sender_status) loop if k not in ('mobile','clinic','automation_version','automatic_enabled','manual_ready') then raise exception 'INVALID_SENDER';end if;end loop;
 for s in select * from public.sms_relay_senders where clinic=d.clinic loop
   if p_sender_status ? s.kind and p_sender_status->s.kind->>'from' is distinct from s.from_phone then raise exception 'SENDER_MISMATCH';end if;
   update public.sms_relay_senders set verified=coalesce((p_sender_status->s.kind->'verified')='true'::jsonb,false) where clinic=d.clinic and kind=s.kind;
 end loop;
 update public.sms_relay_devices set heartbeat_at=clock_timestamp(),public_ip=p_public_ip,
   manual_enabled=coalesce(p_enabled,false) and (not (p_sender_status ? 'automation_version') or (v2 and coalesce(p_sender_status->'manual_ready'='true'::jsonb,false))) and nullif(btrim(approved_ip),'') is not null and approved_ip=p_public_ip,
   automation_version=case when v2 then 2 else 0 end,
   worker_auto_ready=v2 and coalesce(p_sender_status->'automatic_enabled'='true'::jsonb,false) and coalesce(p_sender_status#>'{clinic,verified}'='true'::jsonb,false),
   worker_auto_from=case when v2 then p_sender_status#>>'{clinic,from}' end
 where clinic=d.clinic and id=d.id returning * into d;
 return jsonb_build_object('ok',true,'clinic',d.clinic,'manual_enabled',d.manual_enabled,'automatic_enabled',public.sms_private_auto_ready(d));
end$$;
create or replace function public.sms_private_auto_valid(i public.sms_appointment_auto_intents) returns boolean language plpgsql set search_path=pg_catalog,pg_temp as $$
declare a public.appointments;s public.appointment_settings;c public.sms_appointment_auto_config;t timestamptz;
begin
 select * into a from public.appointments where clinic=i.clinic and id=i.appointment_id for share;
 if not found or a.sms_recipient_verified is not true or public.sms_private_auto_snapshot(a) is distinct from i.snapshot or a.status<>'booked' or a.source not in ('desk','happycall','ledger') or a.naver_key is not null then return false;end if;
 select * into c from public.sms_appointment_auto_config where clinic=i.clinic for share;
 if c.activated_at is null or i.activated_at is distinct from c.activated_at or a.created_at<c.activated_at or i.captured_at<c.activated_at then return false;end if;
 select * into s from public.appointment_settings where clinic=i.clinic for share;
 if not found then return false; end if;
 if i.automation_kind='confirmation' then
   if not s.auto_notify or a.notified_at is not null or public.sms_private_auto_body(public.sms_private_auto_template(s.notify_body,'confirmation'),a) is distinct from i.body then return false;end if;
 else
   if not s.remind_enabled or a.remind_sent_at is not null or public.sms_private_auto_body(public.sms_private_auto_template(s.remind_body,'reminder'),a) is distinct from i.body or i.due_at is distinct from (((a.day-1)+time '17:00') at time zone 'Asia/Seoul') or i.captured_at>i.due_at then return false;end if;
 end if;
 if not public.sms_private_auto_contact_ok(a,i.to_phone) or i.to_phone is distinct from regexp_replace(coalesce(a.phone,''),'[^0-9]','','g') then return false;end if;
 perform 1 from public.sms_relay_senders where clinic=i.clinic and kind='clinic' and enabled and verified and from_phone=i.from_phone for share;
 if not found then return false;end if;
 t:=clock_timestamp();return i.suppression is null and i.body is not null and i.due_at<=t and t<i.expires_at and ((a.day+a.time::time) at time zone 'Asia/Seoul')>t;
end$$;
create or replace function public.sms_private_job(j public.sms_outbox) returns jsonb language sql immutable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('id',j.id,'lease_id',j.lease_id,'clinic',j.clinic,'sender_kind',j.sender_kind,'to_phone',j.to_phone,'from_phone',j.from_phone,'text',j.text,'sms_type',j.sms_type,'not_after',j.not_after) || case when j.purpose in ('appointment_confirmation','appointment_reminder') then jsonb_build_object('automatic',true,'automation_kind',substr(j.purpose,13)) else '{}'::jsonb end;$$;
-- Lock current enrollment through claim/begin commit so an owner pause is ordered
-- before or after, never between, the final database authorization checks.
create or replace function public.sms_private_auto_lock_worker(t text,device uuid,c text) returns public.sms_relay_devices language plpgsql set search_path=pg_catalog,pg_temp as $$
declare d public.sms_relay_devices;begin
 select * into d from public.sms_relay_devices where clinic=c and id=device and active and token_hash=encode(sha256(convert_to(t,'UTF8')),'hex') for share;
 if not found then raise exception 'WORKER_DENIED';end if;return d;end$$;
-- V13 validator retained verbatim except canonical whitespace in the reservation
-- comparison. This protects the reverse direction too (auto reserved first,
-- manually trimmed preview later) without trimming the approved outgoing body.
create or replace function public.sms_private_validate(j public.sms_outbox) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare p public.patients; a public.appointments; r public.recontacts; snap jsonb:='{}'; k text:=j.record_context->>'kind'; today date:=(clock_timestamp() at time zone 'Asia/Seoul')::date; cap int; n int; moment timestamp:=clock_timestamp() at time zone 'Asia/Seoul';
begin
 if j.patient_id is not null then
 select * into p from public.patients where id=j.patient_id and clinic=j.clinic for share;
 if not found then raise exception 'PATIENT_CLINIC_MISMATCH'; end if;
 if p.excluded_at is not null then raise exception 'PATIENT_EXCLUDED'; end if;
 end if;
 if j.appointment_id is not null then
 select * into a from public.appointments where id=j.appointment_id and clinic=j.clinic for share;
 if not found then raise exception 'APPOINTMENT_CLINIC_MISMATCH'; end if;
 if j.patient_id is not null and a.patient_id is distinct from j.patient_id then raise exception 'PATIENT_CLINIC_MISMATCH'; end if;
 if a.patient_id is not null then
 select * into p from public.patients where id=a.patient_id and clinic=j.clinic for share;
 if not found then raise exception 'PATIENT_CLINIC_MISMATCH'; end if;
 if p.excluded_at is not null then raise exception 'PATIENT_EXCLUDED'; end if;
 end if;
 -- Preserve resolveRecipient appointment semantics: appointment phone OR the
 -- validated same-clinic linked patient's registered primary/family phone.
 if regexp_replace(coalesce(a.phone,''),'[^0-9]','','g')<>j.to_phone
   and not (a.patient_id is not null and p.id=a.patient_id
     and (regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')=j.to_phone
       or regexp_replace(coalesce(p.family_phone,''),'[^0-9]','','g')=j.to_phone)) then raise exception 'RECIPIENT_MISMATCH'; end if;
 elsif p.id is null or (regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')<>j.to_phone and regexp_replace(coalesce(p.family_phone,''),'[^0-9]','','g')<>j.to_phone) then raise exception 'RECIPIENT_MISMATCH'; end if;
 if j.recontact_id is not null then
 if j.clinic<>'S' then raise exception 'RECONTACT_S_ONLY'; end if;
 select * into r from public.recontacts where id=j.recontact_id and clinic='S' for share;
 if not found or r.patient_id is distinct from j.patient_id then raise exception 'RECONTACT_PATIENT_MISMATCH'; end if;
 if regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')<>j.to_phone then raise exception 'RECIPIENT_MISMATCH'; end if;
 if r.status not in ('todo','sent','replied') then raise exception 'RECONTACT_INACTIVE'; end if;
 if extract(isodow from moment)=7 or moment::time<time '09:00' or moment::time>=time '21:00' then raise exception 'OUTSIDE_CONTACT_WINDOW'; end if;
 if j.purpose='initial' then
 if k<>'recontact' or r.status<>'todo' then raise exception 'INITIAL_REQUIRES_TODO_RECORD'; end if;
 if exists(select 1 from public.recontacts where clinic='S' and patient_id=p.id and ((sent_at at time zone 'Asia/Seoul')::date=today or (called_at at time zone 'Asia/Seoul')::date=today)) then raise exception 'ALREADY_CONTACTED_TODAY'; end if;
 if exists(select 1 from public.sms_outbox x where x.clinic='S' and x.id<>j.id and x.recontact_id is not null and x.patient_id=p.id and (x.created_at at time zone 'Asia/Seoul')::date=today and x.state in ('pending','claimed','sending','accepted','unknown')) then raise exception 'PATIENT_RESERVED_TODAY'; end if;
 select daily_cap into cap from public.recontact_settings where clinic='S'; if cap is null then raise exception 'RECONTACT_SETTINGS_MISSING'; end if;
 -- Union by candidate prevents counting an accepted job plus its business fact twice.
 select count(*) into n from (select id from public.recontacts where clinic='S' and (sent_at at time zone 'Asia/Seoul')::date=today union select recontact_id from public.sms_outbox where clinic='S' and id<>j.id and recontact_id is not null and purpose='initial' and (created_at at time zone 'Asia/Seoul')::date=today and state in ('pending','claimed','sending','accepted','unknown')) reserved;
 if n>=cap then raise exception 'DAILY_CAP_REACHED'; end if;
 if exists(select 1 from public.appointments where clinic='S' and patient_id=p.id and status='booked' and day>=today) then raise exception 'APPOINTMENT_BOOKED'; end if;
 if exists(select 1 from public.prescriptions where clinic='S' and patient_id=p.id and receive_date>=today-14) then raise exception 'RECENT_HERB_PRESCRIPTION'; end if;
 if exists(select 1 from public.happy_calls h join public.prescriptions rx on rx.id=h.prescription_id and rx.clinic=h.clinic where h.clinic='S' and rx.patient_id=p.id and h.status='pending') then raise exception 'HAPPY_CALL_PENDING'; end if;
 elsif j.purpose<>'followup' or k<>'none' then raise exception 'INVALID_PURPOSE'; end if;
 end if;
 if k='appointment' then
 if (j.record_context->>'appointment_id')::bigint is distinct from j.appointment_id then raise exception 'RECORD_MISMATCH'; end if;
 snap:=jsonb_build_object('patient_id',a.patient_id);
 elsif k='happy_call' then
 if not exists(select 1 from public.happy_calls h join public.prescriptions rx on rx.id=h.prescription_id and rx.clinic=h.clinic where h.id=(j.record_context->>'happy_call_id')::bigint and h.clinic=j.clinic and rx.patient_id=j.patient_id) then raise exception 'RECORD_MISMATCH'; end if;
 if j.record_context->>'memo' is null or length(j.record_context->>'memo')>5000 then raise exception 'RECORD_MISMATCH'; end if;
 elsif k='weekly' then
 if (j.record_context->>'patient_id')::bigint is distinct from p.id or (j.record_context->>'expected_round')::int is distinct from p.weekly_round or (j.record_context->>'planned_date')::date is distinct from p.weekly_next_date or p.weekly_status<>'active' then raise exception 'STALE_WEEKLY'; end if;
 if (j.record_context->>'next_date')::date is null or (j.record_context->>'next_date')::date<=coalesce(p.weekly_next_date,today) or (j.record_context->>'next_date')::date>today+366 then raise exception 'INVALID_NEXT_DATE'; end if;
 -- Business-version reservation, independent of message text, recipient and sender.
 -- Called by both enqueue and begin while holding the clinic advisory transaction lock.
 if exists(select 1 from public.sms_outbox x where x.clinic=j.clinic and x.id<>j.id
   and x.record_context->>'kind'='weekly' and x.patient_id=j.patient_id
   and (x.record_context->>'expected_round')::int=(j.record_context->>'expected_round')::int
   and (x.record_context->>'planned_date')::date is not distinct from (j.record_context->>'planned_date')::date
   and x.state in ('pending','claimed','sending','accepted','unknown')) then raise exception 'WEEKLY_INTENT_RESERVED'; end if;
 snap:=jsonb_build_object('round',p.weekly_round,'planned_date',p.weekly_next_date,'weekday',p.weekly_weekday,'interval',p.weekly_interval);
 elsif k='recontact' then
 if j.recontact_id is null or j.purpose<>'initial' or (j.record_context->>'recontact_id')::bigint is distinct from j.recontact_id or (j.record_context->>'expected_attempts')::int is distinct from r.attempts then raise exception 'STALE_ATTEMPTS'; end if;
 elsif k is distinct from 'none' then raise exception 'INVALID_RECORD'; end if;
 if exists(select 1 from public.sms_outbox x where x.clinic=j.clinic and x.id<>j.id and x.to_phone=j.to_phone and btrim(x.text)=btrim(j.text) and x.state in ('pending','claimed','sending','accepted','unknown') and ((x.created_at at time zone 'Asia/Seoul')::date=today or (
   x.purpose='appointment_confirmation' and x.appointment_id=j.appointment_id and exists (
     select 1 from public.sms_appointment_auto_intents i where i.id=x.id and i.clinic=j.clinic and i.appointment_id=j.appointment_id
       and i.automation_kind='confirmation' and i.bound and clock_timestamp() between i.captured_at and i.expires_at
   )))) then raise exception 'DUPLICATE_RESERVED'; end if;
 -- Bind every appointment-backed preview, even record kind none, to the row
 -- actually inspected above. Audit-only notification/touch changes do not alter
 -- a preview; day/time/status/name/contact/link and every other row field do.
 if j.appointment_id is not null then
   snap:=snap||jsonb_build_object('patient_id',a.patient_id,'appointment',to_jsonb(a)-array['notified_at','notify_note','remind_sent_at','remind_note','updated_at']);
 end if;
 return snap;
end$$;

-- Same cross-purpose reservation as V13 sms_private_validate, evaluated while the
-- clinic's transaction lock is held. A failed business stamp never frees a send.
create or replace function public.sms_private_auto_duplicate(i public.sms_appointment_auto_intents) returns boolean language sql volatile set search_path=pg_catalog,pg_temp as $$
 select exists(select 1 from public.sms_outbox x where x.clinic=i.clinic and x.id<>i.id and x.to_phone=i.to_phone and btrim(x.text)=btrim(i.body) and x.state in ('pending','claimed','sending','accepted','unknown') and (
 (x.created_at at time zone 'Asia/Seoul')::date=(clock_timestamp() at time zone 'Asia/Seoul')::date
 -- Manual reservations for THIS booking during its entire confirmation lifetime
 -- remain binding across midnight. Canonicalize only the comparison, not the SMS.
 or (i.automation_kind='confirmation' and x.purpose in ('initial','followup') and x.appointment_id=i.appointment_id and x.created_at>=i.captured_at and x.created_at<=i.expires_at)));$$;
create or replace function public.sms_private_auto_bound(j public.sms_outbox) returns boolean language plpgsql set search_path=pg_catalog,pg_temp as $$
declare i public.sms_appointment_auto_intents;begin
 select * into i from public.sms_appointment_auto_intents where id=j.id and clinic=j.clinic and appointment_id=j.appointment_id and 'appointment_'||automation_kind=j.purpose and bound for share;
 return found and j.sender_kind='clinic' and j.from_phone=i.from_phone and j.to_phone=i.to_phone and j.text=i.body and j.snapshot=i.snapshot and j.patient_id is not distinct from (i.snapshot->>'patient_id')::bigint and public.sms_private_auto_valid(i) and not public.sms_private_auto_duplicate(i);
end$$;
-- Lock actual approved sender through commit. Check the wall clock AFTER locking,
-- including delayed sender/appointment/opt-out reads. The device is already locked.
create or replace function public.sms_private_auto_final_gate(d public.sms_relay_devices,j public.sms_outbox,v int) returns boolean language plpgsql set search_path=pg_catalog,pg_temp as $$
declare t timestamptz;begin
 perform 1 from public.sms_relay_senders where clinic=d.clinic and kind=j.sender_kind and from_phone=j.from_phone and enabled and verified for share;
 if not found then return false;end if;t:=clock_timestamp();
 return coalesce(d.active and nullif(btrim(d.approved_ip),'') is not null and d.public_ip=d.approved_ip and d.heartbeat_at>t-interval '45 seconds' and j.not_after>t and case when j.purpose in ('appointment_confirmation','appointment_reminder') then v=2 and d.automatic_enabled and d.automation_version=2 and d.worker_auto_ready and j.sender_kind='clinic' and d.worker_auto_from=j.from_phone else d.manual_enabled end,false);
end$$;
create or replace function public.sms_relay_claim(p_token text,p_device_id uuid,p_automation_version integer) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;i public.sms_appointment_auto_intents;auto_ready boolean; n int;scan_time timestamptz;
begin
 -- Acquire as the first lock; VOLATILE reads after waiting use a fresh READ COMMITTED
 -- snapshot. A fixed older transaction snapshot cannot safely authorize an auto job.
 if p_automation_version=2 then
   if current_setting('transaction_isolation')<>'read committed' then return null;end if;
   perform pg_advisory_xact_lock_shared(1397576498,22);
 end if;
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));d:=public.sms_private_auto_lock_worker(p_token,p_device_id,d.clinic);perform public.sms_private_sweep(d.clinic);
 for n in 1..32 loop
 if d.heartbeat_at is null or d.heartbeat_at<=clock_timestamp()-interval '45 seconds' or nullif(btrim(d.approved_ip),'') is null or d.public_ip is distinct from d.approved_ip then return null;end if;
 auto_ready:=coalesce(p_automation_version=2,false) and public.sms_private_auto_ready(d);
 select x.* into j from public.sms_outbox x
 where x.clinic=d.clinic and ((d.manual_enabled and x.purpose in ('initial','followup') and exists(select 1 from public.sms_relay_senders s where s.clinic=x.clinic and s.kind=x.sender_kind and s.from_phone=x.from_phone and s.enabled and s.verified)) or (auto_ready and x.purpose in ('appointment_confirmation','appointment_reminder')))
 and (x.state='pending' or (x.state='claimed' and x.claimed_at<clock_timestamp()-interval '30 seconds')) and x.not_after>clock_timestamp() order by x.created_at for update skip locked limit 1;
 if found then
   if j.purpose in ('appointment_confirmation','appointment_reminder') and not coalesce(public.sms_private_auto_bound(j),false) then update public.sms_outbox set state='failed',error_code='REVALIDATION_DENIED' where id=j.id;continue;end if;
 else
   if not auto_ready then return null;end if;
   -- Both index bounds are parameters, not volatile expressions per indexed row.
   -- Maximum intent lifetime is 30 minutes; expired history remains durable.
   scan_time:=clock_timestamp();
   select * into i from public.sms_appointment_auto_intents where clinic=d.clinic and not bound and suppression is null and due_at>scan_time-interval '30 minutes' and due_at<=scan_time and expires_at>scan_time order by due_at,id for update skip locked limit 1;
   if not found then return null;end if;
   if not public.sms_private_auto_valid(i) or public.sms_private_auto_duplicate(i) then update public.sms_appointment_auto_intents set suppression='REVALIDATION_DENIED' where id=i.id;continue;end if;
   -- Do not burn the job TTL if a blocking validation outlived this heartbeat.
   j.clinic:=i.clinic;j.purpose:='appointment_'||i.automation_kind;j.sender_kind:='clinic';j.from_phone:=i.from_phone;j.not_after:=i.expires_at;
   if not public.sms_private_auto_final_gate(d,j,p_automation_version) then return null;end if;
   insert into public.sms_outbox(id,clinic,request_id,payload,actor,patient_id,appointment_id,purpose,sender_kind,to_phone,from_phone,text,sms_type,staff,record_context,snapshot,not_after)
   values(i.id,i.clinic,i.id,jsonb_build_object('intent',i.id),i.actor,(i.snapshot->>'patient_id')::bigint,i.appointment_id,'appointment_'||i.automation_kind,'clinic',i.to_phone,i.from_phone,i.body,case when public.sms_private_auto_bytes(i.body)<=90 then 'SMS' else 'LMS' end,'예약자동',jsonb_build_object('kind','appointment_'||i.automation_kind),i.snapshot,least(i.expires_at,clock_timestamp()+interval '120 seconds')) returning * into j;
   update public.sms_appointment_auto_intents set bound=true where id=i.id;
 end if;
 if not public.sms_private_auto_final_gate(d,j,p_automation_version) then return null;end if;
 update public.sms_outbox set state='claimed',device_id=d.id,lease_id=gen_random_uuid(),claimed_at=clock_timestamp() where id=j.id returning * into j;return public.sms_private_job(j);
 end loop;return null;
end$$;
create or replace function public.sms_relay_claim(p_token text,p_device_id uuid) returns jsonb language sql security definer set search_path=pg_catalog,pg_temp as $$select public.sms_relay_claim(p_token,p_device_id,1);$$;
create or replace function public.sms_relay_begin(p_token text,p_device_id uuid,p_id uuid,p_lease_id uuid,p_automation_version integer) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;i public.sms_appointment_auto_intents;snap jsonb;
begin
 -- Acquire as the first lock; VOLATILE reads after waiting use a fresh READ COMMITTED
 -- snapshot. A fixed older transaction snapshot cannot safely authorize an auto job.
 if p_automation_version=2 then
   if current_setting('transaction_isolation')<>'read committed' then return null;end if;
   perform pg_advisory_xact_lock_shared(1397576498,22);
 end if;
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));d:=public.sms_private_auto_lock_worker(p_token,p_device_id,d.clinic);perform public.sms_private_sweep(d.clinic);
 select * into j from public.sms_outbox where id=p_id and clinic=d.clinic and device_id=d.id and lease_id=p_lease_id for update;
 if not found or j.state<>'claimed' or d.heartbeat_at is null or d.heartbeat_at<=clock_timestamp()-interval '45 seconds' or d.approved_ip is null or d.public_ip is distinct from d.approved_ip then return null;end if;
 if j.purpose in ('appointment_confirmation','appointment_reminder') then
   if p_automation_version is distinct from 2 or not public.sms_private_auto_ready(d) or j.from_phone is distinct from d.worker_auto_from then return null;end if;
   if not coalesce(public.sms_private_auto_bound(j),false) then
     update public.sms_outbox set state='failed',error_code='REVALIDATION_DENIED' where id=j.id;return null;
   end if;
 else
   if not d.manual_enabled or not exists(select 1 from public.sms_relay_senders where clinic=d.clinic and kind=j.sender_kind and from_phone=j.from_phone and enabled and verified) then return null;end if;
   begin snap:=public.sms_private_validate(j);
   -- Already queued V13 manual jobs have no V22 column in their preview. Compare
   -- the original shape without rewriting the stored job or exempting any V13 field.
   if j.snapshot ? 'appointment' and not ((j.snapshot->'appointment') ? 'sms_recipient_verified') then snap:=snap #- '{appointment,sms_recipient_verified}';end if;
   if snap is distinct from j.snapshot then raise exception 'RECORD_CHANGED';end if;
   exception when others then update public.sms_outbox set state='failed',error_code='REVALIDATION_DENIED' where id=j.id;return null;end;
 end if;
 if j.not_after<=clock_timestamp() then update public.sms_outbox set state='expired',error_code='TTL_EXPIRED' where id=j.id;return null;end if;
 if not public.sms_private_auto_final_gate(d,j,p_automation_version) then return null;end if;
 update public.sms_outbox set state='sending',sending_at=clock_timestamp() where id=j.id returning * into j;return public.sms_private_job(j);
end$$;
create or replace function public.sms_relay_begin(p_token text,p_device_id uuid,p_id uuid,p_lease_id uuid) returns jsonb language sql security definer set search_path=pg_catalog,pg_temp as $$select public.sms_relay_begin(p_token,p_device_id,p_id,p_lease_id,1);$$;
create or replace function public.sms_relay_finish(p_token text,p_device_id uuid,p_id uuid,p_lease_id uuid,p_outcome text,p_message_id text,p_error_code text) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;rec public.sms_relay_receipts;k text;pid bigint;ledger_name text;oldsub text:=current_setting('request.jwt.claim.sub',true);begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));d:=public.sms_private_auto_lock_worker(p_token,p_device_id,d.clinic);
 select * into j from public.sms_outbox where id=p_id and clinic=d.clinic and device_id=d.id and lease_id=p_lease_id for update;
 if not found then raise exception 'LEASE_MISMATCH';end if;
 if p_outcome is null or p_outcome not in ('accepted','failed','unknown') or (p_outcome='accepted' and nullif(btrim(p_message_id),'') is null) or length(coalesce(p_message_id,''))>256 or length(coalesce(p_error_code,''))>100 then raise exception 'INVALID_RECEIPT';end if;
 select * into rec from public.sms_relay_receipts where job_id=j.id;
 if found then if rec.outcome<>p_outcome or rec.message_id is distinct from nullif(btrim(p_message_id),'') or rec.error_code is distinct from p_error_code then raise exception 'RECEIPT_MISMATCH';end if;
 else
 if j.state not in ('sending','unknown') then raise exception 'NOT_SENDING';end if;
 insert into public.sms_relay_receipts(job_id,clinic,lease_id,outcome,message_id,error_code,accepted_audit) values(j.id,j.clinic,j.lease_id,p_outcome,nullif(btrim(p_message_id),''),p_error_code,jsonb_build_object('actor',j.actor,'staff',j.staff,'record',j.record_context));
 update public.sms_outbox set state=p_outcome,message_id=nullif(btrim(p_message_id),''),error_code=p_error_code where id=j.id;
 -- Accepted receipt/outbox are outside BOTH independent caught savepoints.
 -- A missing patient uses the real nullable SMS-ledger FK; a concurrent deletion
 -- cannot invalidate a selected existing FK while its key-share lock is held.
 if p_outcome='accepted' then
 begin
 if j.purpose in ('appointment_confirmation','appointment_reminder') then
   select p.id into pid from public.patients p where p.clinic=j.clinic and p.id=j.patient_id for key share;
   ledger_name:=j.snapshot->>'patient_name';
 else
 select p.id into pid from public.patients p where p.clinic=j.clinic
   and p.id=coalesce(j.patient_id,(select a.patient_id from public.appointments a where a.id=j.appointment_id and a.clinic=j.clinic)) for key share;
 ledger_name:=coalesce((select name from public.patients where id=pid and clinic=j.clinic),(select patient_name from public.appointments where id=j.appointment_id and clinic=j.clinic),'');end if;
 insert into public.sms_logs(clinic,patient_id,patient_name,recipient_label,to_phone,text,sms_type,staff_name,ok,message_id) values(j.clinic,pid,ledger_name,'병원 릴레이',j.to_phone,j.text,j.sms_type,j.staff,true,nullif(btrim(p_message_id),''));
 exception when others then
 update public.sms_outbox set warning=concat_ws(';',nullif(warning,''),'ACCEPTED_SMS_LEDGER_FAILED') where id=j.id;
 end;
 begin
 perform set_config('request.jwt.claim.sub',j.actor::text,true);
 if public.current_clinic() is distinct from j.clinic then raise exception 'STAFF_MAPPING_CHANGED';end if;
 k:=j.record_context->>'kind';
 if j.purpose in ('appointment_confirmation','appointment_reminder') then
 -- A receipt for the old booking must not mark a subsequently edited booking.
 if j.purpose='appointment_confirmation' then
 update public.appointments a set notified_at=clock_timestamp(),notify_note='예약 자동 확인 문자' where a.clinic=j.clinic and a.id=j.appointment_id and a.notified_at is null and public.sms_private_auto_snapshot(a)=j.snapshot;
 else
 update public.appointments a set remind_sent_at=clock_timestamp(),remind_note='예약 전날 자동 리마인더' where a.clinic=j.clinic and a.id=j.appointment_id and a.remind_sent_at is null and public.sms_private_auto_snapshot(a)=j.snapshot;
 end if;
 if not found then raise exception 'RECORD_CHANGED';end if;
 elsif k='appointment' then update public.appointments set notified_at=clock_timestamp(),notify_note='직접 문자' where id=j.appointment_id and clinic=j.clinic and patient_id is not distinct from (j.snapshot->>'patient_id')::bigint;if not found then raise exception 'RECORD_CHANGED';end if;
 elsif k='happy_call' then
 update public.happy_calls h set status='contacted' where h.id=(j.record_context->>'happy_call_id')::bigint and h.clinic=j.clinic and exists(select 1 from public.prescriptions rx where rx.id=h.prescription_id and rx.clinic=j.clinic and rx.patient_id=j.patient_id);if not found then raise exception 'RECORD_CHANGED';end if;
 insert into public.contact_logs(clinic,happy_call_id,action,channel,memo,staff_name) values(j.clinic,(j.record_context->>'happy_call_id')::bigint,'contacted','sms',j.record_context->>'memo',j.staff);
 elsif k='weekly' then
 update public.patients set weekly_round=weekly_round+1,weekly_next_date=(j.record_context->>'next_date')::date where id=j.patient_id and clinic=j.clinic and weekly_round=(j.snapshot->>'round')::int and weekly_next_date is not distinct from (j.snapshot->>'planned_date')::date and weekly_weekday=(j.snapshot->>'weekday')::int and weekly_interval=(j.snapshot->>'interval')::int;if not found then raise exception 'STALE_WEEKLY';end if;
 insert into public.weekly_contacts(clinic,patient_id,round,planned_date,action,message,staff_name) values(j.clinic,j.patient_id,(j.snapshot->>'round')::int,coalesce((j.snapshot->>'planned_date')::date,(j.created_at at time zone 'Asia/Seoul')::date),'sent',j.text,j.staff);
 elsif k='recontact' then
 -- The legacy helper guards attempts but does not bind the original recipient.
 -- Lock and rebind first so a post-begin relink cannot attribute A's send to B.
 perform 1 from public.recontacts r where r.id=j.recontact_id and r.clinic=j.clinic
   and r.patient_id=j.patient_id and r.attempts=(j.record_context->>'expected_attempts')::int for update;
 if not found then raise exception 'RECONTACT_RECORD_CHANGED'; end if;
 perform public.recontact_record_sent(j.recontact_id,(j.record_context->>'expected_attempts')::int,j.staff,j.text);
 end if;
 update public.sms_outbox set recorded_by_relay=true where id=j.id;
 exception when others then update public.sms_outbox set warning=concat_ws(';',nullif(warning,''),'ACCEPTED_BUSINESS_RECORD_FAILED') where id=j.id;
 end;
 perform set_config('request.jwt.claim.sub',coalesce(oldsub,''),true);
 end if;
 end if;
 select * into j from public.sms_outbox where id=p_id;
 return jsonb_build_object('state',j.state,'recorded_by_relay',j.recorded_by_relay,'warning',j.warning);end$$;
create or replace function public.sms_transport_status() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c text:=public.sms_private_staff(); online boolean; enabled boolean; senders jsonb; begin
 select coalesce(bool_or(active and heartbeat_at>clock_timestamp()-interval '45 seconds'),false),coalesce(bool_or(active and manual_enabled and heartbeat_at>clock_timestamp()-interval '45 seconds' and nullif(btrim(approved_ip),'') is not null and public_ip=approved_ip),false) into online,enabled from public.sms_relay_devices where clinic=c;
 select jsonb_object_agg(k,jsonb_build_object('from',s.from_phone,'verified',coalesce(s.verified,false),'configured',coalesce(s.enabled,false))) into senders from (values('mobile'),('clinic')) kinds(k) left join public.sms_relay_senders s on s.clinic=c and s.kind=k;
 return jsonb_build_object('clinic',c,'device_online',online,'manual_enabled',enabled,'senders',senders,'notice',case when enabled then '' else 'Hospital relay paused or offline' end); end$$;
-- Pure projection (no sweep, inserts, writes or schedule scan) for staff/UI polling.
create or replace function public.sms_private_auto_view(c text,a bigint,k text) returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('state',case when i.id is null then 'not_requested' when i.suppression is not null then 'suppressed'
 when j.state='sending' and j.sending_at<=clock_timestamp()-interval '120 seconds' then 'unknown'
 when j.state in ('pending','claimed') and j.not_after<=clock_timestamp() then 'expired'
 when j.state is not null then j.state when i.expires_at<=clock_timestamp() then 'expired' else 'pending' end,
 'job_id',j.id,'message_id',j.message_id,'error_code',coalesce(j.error_code,i.suppression),'warning',j.warning)
 from (values(1)) x(dummy) left join public.sms_appointment_auto_intents i on i.clinic=c and i.appointment_id=a and i.automation_kind=k left join public.sms_outbox j on j.id=i.id and j.clinic=c;$$;
create or replace function public.sms_appointment_auto_status(p_appointment_id bigint default null) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare c text:=public.sms_private_staff();act timestamptz;configured boolean;enabled boolean;online boolean;verified boolean; ready boolean; cf jsonb; rm jsonb;
begin
 select activated_at into act from public.sms_appointment_auto_config where clinic=c;
 select exists(select 1 from public.sms_relay_senders rs where rs.clinic=c and rs.kind='clinic' and rs.enabled) and exists(select 1 from public.sms_relay_devices where clinic=c and active and nullif(btrim(approved_ip),'') is not null) into configured;
 select exists(select 1 from public.sms_relay_senders rs where rs.clinic=c and rs.kind='clinic' and rs.enabled and rs.verified) into verified;
 select coalesce(bool_or(active and heartbeat_at>clock_timestamp()-interval '45 seconds'),false),coalesce(bool_or(public.sms_private_auto_ready(d)),false) into online,ready from public.sms_relay_devices d where clinic=c;
 enabled:=act is not null and act<=clock_timestamp() and exists(select 1 from public.appointment_settings where clinic=c and (auto_notify or remind_enabled)) and ready;
 if p_appointment_id is not null then
   perform 1 from public.appointments where clinic=c and id=p_appointment_id;if not found then raise exception 'APPOINTMENT_NOT_FOUND';end if;
   cf:=public.sms_private_auto_view(c,p_appointment_id,'confirmation');rm:=public.sms_private_auto_view(c,p_appointment_id,'reminder');
 end if;
 return jsonb_build_object('clinic',c,'configured',configured,'auto_enabled',enabled,'activated_at',act,'device_online',online,'sender_verified',verified,'notice',case when enabled then '' else '예약 자동 문자가 꺼져 있거나 릴레이가 준비되지 않았습니다.' end,'confirmation',cf,'reminder',rm);
end$$;
-- Supabase defaults may explicitly grant ALL to the service role, even with RLS.
-- Limit changes to relay objects and retain the V13 staff/worker APIs.
revoke all on public.sms_relay_devices,public.sms_relay_senders,public.sms_outbox,public.sms_relay_receipts from public,anon,authenticated,service_role;
do $$declare f record;begin for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (left(p.proname,12)='sms_private_' or p.proname in ('sms_appointment_auto_status','sms_relay_claim','sms_relay_begin','sms_relay_finish','sms_relay_heartbeat','sms_enqueue','sms_job_status','sms_transport_status')) loop
 execute 'revoke all on function '||f.signature||' from public,anon,authenticated,service_role';
 execute 'alter function '||f.signature||' set search_path=pg_catalog,pg_temp';end loop;end$$;
grant execute on function public.sms_transport_status(),public.sms_enqueue(uuid,text,text,text,bigint,bigint,bigint,text,text,jsonb),public.sms_job_status(uuid) to authenticated;
grant execute on function public.sms_relay_heartbeat(text,uuid,text,boolean,jsonb),public.sms_relay_finish(text,uuid,uuid,uuid,text,text,text) to anon;
grant execute on function public.sms_appointment_auto_status(bigint) to authenticated;
grant execute on function public.sms_relay_claim(text,uuid),public.sms_relay_claim(text,uuid,int),public.sms_relay_begin(text,uuid,uuid,uuid),public.sms_relay_begin(text,uuid,uuid,uuid,int) to anon;
notify pgrst,'reload schema';
commit;
-- Consent + dispatch transactions: consent lock first, then clinic lock and row locks.
-- Never mix owner activation/maintenance or external provider I/O in one transaction
-- with patient consent writes. For compound patient mutations take the exclusive
-- transaction lock (1397576498,22) before ANY row/clinic locks (see recontact_opt_out).
-- The begin transaction is the authorization linearization point; later committed
-- opt-outs cannot recall a provider request that was already authorized.
-- OWNER RUNBOOK ONLY (not executed). Verify V2 host enrollment, clinic sender, IP and
-- local opt-in before separately authorizing EACH clinic. In ONE transaction per clinic:
-- BEGIN;
-- Lock in the same order for EVERY activation, refresh, or pause. Ensure all three
-- expected rows exist; roll back if any prerequisite is absent. Set cutoff AFTER locks.
-- SELECT 1 FROM public.sms_relay_devices WHERE clinic=:clinic AND id=:approved_device AND active FOR UPDATE;
-- SELECT 1 FROM public.sms_appointment_auto_config WHERE clinic=:clinic FOR UPDATE;
-- SELECT 1 FROM public.appointment_settings WHERE clinic=:clinic FOR UPDATE;
-- UPDATE public.sms_relay_devices SET automatic_enabled=true WHERE clinic=:clinic AND id=:approved_device AND active;
-- UPDATE public.sms_appointment_auto_config SET activated_at=clock_timestamp() WHERE clinic=:clinic;
-- UPDATE public.appointment_settings SET auto_notify=true,remind_enabled=true WHERE clinic=:clinic;
-- COMMIT;
-- Pause by setting activated_at=NULL and device automatic_enabled=false. A later new cutoff
-- invalidates old outstanding intents. Never reuse/backdate an old cutoff; never seed from appointments.
