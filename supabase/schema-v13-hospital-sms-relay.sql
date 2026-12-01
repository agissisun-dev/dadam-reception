-- Manual hospital relay only. Enrollment is SQL-owner-only, no credentials seeded.
begin;
create table if not exists public.sms_relay_devices (
 id uuid not null, clinic text not null check(clinic in ('S','N')),
 token_hash text not null unique check(token_hash ~ '^[0-9a-f]{64}$'),
 active boolean not null default false, manual_enabled boolean not null default false,
 heartbeat_at timestamptz, public_ip text, approved_ip text,
 primary key(clinic,id)
);
-- Upgrade earlier unapplied/dev V13 shape without deleting or rewriting enrollment.
-- Do not CASCADE: an unexpected external FK must abort, not lose another object's integrity.
do $device_clinic_pk$
declare pk record; id_att smallint; clinic_att smallint;
begin
 lock table public.sms_relay_devices in access exclusive mode;
 select attnum into id_att from pg_attribute where attrelid='public.sms_relay_devices'::regclass and attname='id' and not attisdropped;
 select attnum into clinic_att from pg_attribute where attrelid='public.sms_relay_devices'::regclass and attname='clinic' and not attisdropped;
 select conname,conkey into pk from pg_constraint where conrelid='public.sms_relay_devices'::regclass and contype='p';
 if found then
   if pk.conkey=array[id_att]::smallint[] then
     execute format('alter table public.sms_relay_devices drop constraint %I',pk.conname);
     alter table public.sms_relay_devices add constraint sms_relay_devices_pkey primary key(clinic,id);
   elsif pk.conkey is distinct from array[clinic_att,id_att]::smallint[] then
     raise exception 'UNEXPECTED_SMS_DEVICE_PRIMARY_KEY';
   end if;
 else
   alter table public.sms_relay_devices add constraint sms_relay_devices_pkey primary key(clinic,id);
 end if;
end $device_clinic_pk$;
create table if not exists public.sms_relay_senders (
 clinic text not null check(clinic in ('S','N')), kind text not null check(kind in ('mobile','clinic')),
 from_phone text not null check(from_phone ~ '^[0-9]{8,11}$'),
 enabled boolean not null default false, verified boolean not null default false,
 primary key(clinic,kind)
);
create table if not exists public.sms_outbox (
 id uuid primary key default gen_random_uuid(), clinic text not null check(clinic in ('S','N')),
 request_id uuid not null, payload jsonb not null, actor uuid not null,
 patient_id bigint, appointment_id bigint, recontact_id bigint, purpose text not null,
 sender_kind text not null, to_phone text not null, from_phone text not null, text text not null,
 sms_type text not null check(sms_type in ('SMS','LMS')), staff text not null,
 record_context jsonb not null, snapshot jsonb not null default '{}',
 state text not null default 'pending' check(state in ('pending','claimed','sending','accepted','failed','unknown','expired')),
 created_at timestamptz not null default clock_timestamp(), not_after timestamptz not null default clock_timestamp()+interval '120 seconds',
 device_id uuid, lease_id uuid, claimed_at timestamptz, sending_at timestamptz,
 message_id text, error_code text, warning text, recorded_by_relay boolean not null default false,
 unique(clinic,request_id)
);
create index if not exists sms_outbox_claim_idx on public.sms_outbox(clinic,state,created_at);
create table if not exists public.sms_relay_receipts (
 job_id uuid primary key references public.sms_outbox(id), clinic text not null,
 lease_id uuid not null, outcome text not null check(outcome in ('accepted','failed','unknown')),
 message_id text, error_code text, accepted_audit jsonb not null,
 created_at timestamptz not null default clock_timestamp()
);
create unique index if not exists sms_relay_vendor_unique on public.sms_relay_receipts(clinic,message_id) where message_id is not null;
-- No table privileges, including SELECT of hashed worker credentials. Staff use sanitized RPCs.
do $$declare t text; begin foreach t in array array['sms_relay_devices','sms_relay_senders','sms_outbox','sms_relay_receipts'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
end loop; end$$;

create or replace function public.sms_private_staff() returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare c text; begin c:=public.current_clinic(); if auth.uid() is null or c is null or c not in ('S','N') then raise exception 'CLINIC_REQUIRED'; end if; return c; end$$;
create or replace function public.sms_private_worker(t text,d uuid) returns public.sms_relay_devices language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.sms_relay_devices; begin
 if t is null or length(t)<43 or length(t)>512 then raise exception 'WORKER_DENIED'; end if;
 -- The globally unique token hash selects its clinic; physical UUID alone is never authority.
 select * into v from public.sms_relay_devices where id=d and active and token_hash=encode(sha256(convert_to(t,'UTF8')),'hex');
 if not found then raise exception 'WORKER_DENIED'; end if; return v; end$$;
create or replace function public.sms_private_sweep(c text) returns void language plpgsql security definer set search_path=public,pg_temp as $$begin
 update public.sms_outbox set state='unknown',error_code='SENDING_TIMEOUT' where clinic=c and state='sending' and sending_at<clock_timestamp()-interval '120 seconds';
 update public.sms_outbox set state='expired',error_code='TTL_EXPIRED' where clinic=c and state in ('pending','claimed') and not_after<=clock_timestamp();
end$$;
create or replace function public.sms_private_validate(j public.sms_outbox) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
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
 if exists(select 1 from public.sms_outbox x where x.clinic=j.clinic and x.id<>j.id and x.to_phone=j.to_phone and x.text=j.text and x.state in ('pending','claimed','sending','accepted','unknown') and (x.created_at at time zone 'Asia/Seoul')::date=today) then raise exception 'DUPLICATE_RESERVED'; end if;
 -- Bind every appointment-backed preview, even record kind none, to the row
 -- actually inspected above. Audit-only notification/touch changes do not alter
 -- a preview; day/time/status/name/contact/link and every other row field do.
 if j.appointment_id is not null then
   snap:=snap||jsonb_build_object('patient_id',a.patient_id,'appointment',to_jsonb(a)-array['notified_at','notify_note','remind_sent_at','remind_note','updated_at']);
 end if;
 return snap;
end$$;
create or replace function public.sms_transport_status() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c text:=public.sms_private_staff(); online boolean; enabled boolean; senders jsonb; begin
 select coalesce(bool_or(active and heartbeat_at>clock_timestamp()-interval '45 seconds'),false),coalesce(bool_or(active and manual_enabled and heartbeat_at>clock_timestamp()-interval '45 seconds' and public_ip=approved_ip),false) into online,enabled from public.sms_relay_devices where clinic=c;
 select jsonb_object_agg(k,jsonb_build_object('from',s.from_phone,'verified',coalesce(s.verified,false),'configured',coalesce(s.enabled,false))) into senders from (values('mobile'),('clinic')) kinds(k) left join public.sms_relay_senders s on s.clinic=c and s.kind=k;
 return jsonb_build_object('clinic',c,'device_online',online,'manual_enabled',enabled,'senders',senders,'notice',case when enabled then '' else 'Hospital relay paused or offline' end); end$$;
create or replace function public.sms_enqueue(p_request_id uuid,p_to text,p_text text,p_sender_kind text,p_patient_id bigint,p_appointment_id bigint,p_recontact_id bigint,p_purpose text,p_staff text,p_record jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c text:=public.sms_private_staff(); j public.sms_outbox; old public.sms_outbox; b int; begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||c)); perform public.sms_private_sweep(c);
 j.id:=gen_random_uuid();j.clinic:=c;j.request_id:=p_request_id;j.actor:=auth.uid();j.to_phone:=regexp_replace(coalesce(p_to,''),'[^0-9]','','g');j.text:=btrim(p_text);j.sender_kind:=p_sender_kind;j.patient_id:=nullif(p_patient_id,0);j.appointment_id:=nullif(p_appointment_id,0);j.recontact_id:=nullif(p_recontact_id,0);j.purpose:=coalesce(p_purpose,'initial');j.staff:=btrim(p_staff);j.record_context:=coalesce(p_record,'{"kind":"none"}');
 j.payload:=jsonb_build_array(j.to_phone,j.text,j.sender_kind,j.patient_id,j.appointment_id,j.recontact_id,j.purpose,j.staff,j.record_context);
 select * into old from public.sms_outbox where clinic=c and request_id=p_request_id;
 if found then if old.payload is distinct from j.payload then raise exception 'IDEMPOTENCY_MISMATCH'; end if; return jsonb_build_object('id',old.id,'state',old.state); end if;
 select coalesce(sum(case when ascii(ch)<128 then 1 else 2 end),0) into b from regexp_split_to_table(j.text,'') ch;
 if p_request_id is null or j.to_phone !~ '^01[016789][0-9]{7,8}$' or j.text is null or j.text='' or b>2000 or j.staff is null or j.staff='' or length(j.staff)>20 or (j.patient_id is null and j.appointment_id is null) or j.purpose not in ('initial','followup') then raise exception 'INVALID_REQUEST'; end if;
 select from_phone into j.from_phone from public.sms_relay_senders where clinic=c and kind=p_sender_kind and enabled and verified;
 if not found or not (public.sms_transport_status()->>'manual_enabled')::boolean then raise exception 'RELAY_NOT_READY'; end if;
 j.snapshot:=public.sms_private_validate(j); j.sms_type:=case when b<=90 then 'SMS' else 'LMS' end;
 insert into public.sms_outbox(id,clinic,request_id,payload,actor,patient_id,appointment_id,recontact_id,purpose,sender_kind,to_phone,from_phone,text,sms_type,staff,record_context,snapshot) values(j.id,c,p_request_id,j.payload,j.actor,j.patient_id,j.appointment_id,j.recontact_id,j.purpose,j.sender_kind,j.to_phone,j.from_phone,j.text,j.sms_type,j.staff,j.record_context,j.snapshot);
 return jsonb_build_object('id',j.id,'state','pending'); end$$;
create or replace function public.sms_job_status(p_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$declare c text:=public.sms_private_staff();j public.sms_outbox;begin perform public.sms_private_sweep(c);select * into j from public.sms_outbox where id=p_id and clinic=c;if not found then raise exception 'JOB_NOT_FOUND';end if;return jsonb_build_object('id',j.id,'state',j.state,'message_id',j.message_id,'error_code',j.error_code,'warning',j.warning,'recorded_by_relay',j.recorded_by_relay);end$$;
create or replace function public.sms_relay_heartbeat(p_token text,p_device_id uuid,p_public_ip text,p_enabled boolean,p_sender_status jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);s public.sms_relay_senders;k text; begin
 if length(coalesce(p_public_ip,''))>64 then raise exception 'INVALID_IP';end if;
 for k in select jsonb_object_keys(p_sender_status) loop if k not in ('mobile','clinic') then raise exception 'INVALID_SENDER';end if;end loop;
 for s in select * from public.sms_relay_senders where clinic=d.clinic loop
 if p_sender_status ? s.kind and p_sender_status->s.kind->>'from' is distinct from s.from_phone then raise exception 'SENDER_MISMATCH';end if;
 update public.sms_relay_senders set verified=coalesce((p_sender_status->s.kind->>'verified')::boolean,false) where clinic=d.clinic and kind=s.kind;
 end loop;
 update public.sms_relay_devices set heartbeat_at=clock_timestamp(),public_ip=p_public_ip,manual_enabled=coalesce(p_enabled,false) and approved_ip is not null and approved_ip=p_public_ip where id=d.id and clinic=d.clinic returning * into d;
 return jsonb_build_object('ok',true,'clinic',d.clinic,'manual_enabled',d.manual_enabled);end$$;
create or replace function public.sms_private_job(j public.sms_outbox) returns jsonb language sql immutable as $$select jsonb_build_object('id',j.id,'lease_id',j.lease_id,'clinic',j.clinic,'sender_kind',j.sender_kind,'to_phone',j.to_phone,'from_phone',j.from_phone,'text',j.text,'sms_type',j.sms_type,'not_after',j.not_after)$$;
create or replace function public.sms_relay_claim(p_token text,p_device_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));perform public.sms_private_sweep(d.clinic);
 if not d.manual_enabled or d.heartbeat_at is null or d.heartbeat_at<=clock_timestamp()-interval '45 seconds' or d.public_ip is distinct from d.approved_ip then return null;end if;
 select x.* into j from public.sms_outbox x join public.sms_relay_senders s on s.clinic=x.clinic and s.kind=x.sender_kind and s.from_phone=x.from_phone and s.enabled and s.verified where x.clinic=d.clinic and (x.state='pending' or (x.state='claimed' and x.claimed_at<clock_timestamp()-interval '30 seconds')) and x.not_after>clock_timestamp() order by x.created_at for update of x skip locked limit 1;
 if not found then return null;end if;
 update public.sms_outbox set state='claimed',device_id=d.id,lease_id=gen_random_uuid(),claimed_at=clock_timestamp() where id=j.id returning * into j;return public.sms_private_job(j);end$$;
create or replace function public.sms_relay_begin(p_token text,p_device_id uuid,p_id uuid,p_lease_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;snap jsonb;begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));perform public.sms_private_sweep(d.clinic);
 select * into j from public.sms_outbox where id=p_id and clinic=d.clinic and device_id=d.id and lease_id=p_lease_id for update;
 if not found or j.state<>'claimed' then return null;end if;
 if not d.manual_enabled or d.heartbeat_at<=clock_timestamp()-interval '45 seconds' or d.public_ip is distinct from d.approved_ip or not exists(select 1 from public.sms_relay_senders where clinic=d.clinic and kind=j.sender_kind and from_phone=j.from_phone and enabled and verified) then return null;end if;
 begin snap:=public.sms_private_validate(j);if snap is distinct from j.snapshot then raise exception 'RECORD_CHANGED';end if;
 exception when others then update public.sms_outbox set state='failed',error_code='REVALIDATION_DENIED' where id=j.id;return null;end;
 update public.sms_outbox set state='sending',sending_at=clock_timestamp() where id=j.id returning * into j;return public.sms_private_job(j);end$$;
create or replace function public.sms_relay_finish(p_token text,p_device_id uuid,p_id uuid,p_lease_id uuid,p_outcome text,p_message_id text,p_error_code text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.sms_relay_devices:=public.sms_private_worker(p_token,p_device_id);j public.sms_outbox;rec public.sms_relay_receipts;k text;pid bigint;oldsub text:=current_setting('request.jwt.claim.sub',true);begin
 perform pg_advisory_xact_lock(hashtext('sms-relay-'||d.clinic));
 select * into j from public.sms_outbox where id=p_id and clinic=d.clinic and device_id=d.id and lease_id=p_lease_id for update;
 if not found then raise exception 'LEASE_MISMATCH';end if;
 if p_outcome is null or p_outcome not in ('accepted','failed','unknown') or (p_outcome='accepted' and nullif(btrim(p_message_id),'') is null) or length(coalesce(p_message_id,''))>200 or length(coalesce(p_error_code,''))>100 then raise exception 'INVALID_RECEIPT';end if;
 select * into rec from public.sms_relay_receipts where job_id=j.id;
 if found then if rec.outcome<>p_outcome or rec.message_id is distinct from nullif(btrim(p_message_id),'') then raise exception 'RECEIPT_MISMATCH';end if;
 else
 if j.state not in ('sending','unknown') then raise exception 'NOT_SENDING';end if;
 insert into public.sms_relay_receipts(job_id,clinic,lease_id,outcome,message_id,error_code,accepted_audit) values(j.id,j.clinic,j.lease_id,p_outcome,nullif(btrim(p_message_id),''),p_error_code,jsonb_build_object('actor',j.actor,'staff',j.staff,'record',j.record_context));
 update public.sms_outbox set state=p_outcome,message_id=nullif(btrim(p_message_id),''),error_code=p_error_code where id=j.id;
 -- Accepted receipt/outbox are outside BOTH independent caught savepoints.
 -- A missing patient uses the real nullable SMS-ledger FK; a concurrent deletion
 -- cannot invalidate a selected existing FK while its key-share lock is held.
 if p_outcome='accepted' then
 begin
 select p.id into pid from public.patients p where p.clinic=j.clinic
   and p.id=coalesce(j.patient_id,(select a.patient_id from public.appointments a where a.id=j.appointment_id and a.clinic=j.clinic)) for key share;
 insert into public.sms_logs(clinic,patient_id,patient_name,recipient_label,to_phone,text,sms_type,staff_name,ok,message_id) values(j.clinic,pid,coalesce((select name from public.patients where id=pid and clinic=j.clinic),(select patient_name from public.appointments where id=j.appointment_id and clinic=j.clinic),''),'병원 릴레이',j.to_phone,j.text,j.sms_type,j.staff,true,p_message_id);
 exception when others then
 update public.sms_outbox set warning=concat_ws(';',nullif(warning,''),'ACCEPTED_SMS_LEDGER_FAILED') where id=j.id;
 end;
 begin
 perform set_config('request.jwt.claim.sub',j.actor::text,true);
 if public.current_clinic() is distinct from j.clinic then raise exception 'STAFF_MAPPING_CHANGED';end if;
 k:=j.record_context->>'kind';
 if k='appointment' then update public.appointments set notified_at=clock_timestamp(),notify_note='직접 문자' where id=j.appointment_id and clinic=j.clinic and patient_id is not distinct from (j.snapshot->>'patient_id')::bigint;if not found then raise exception 'RECORD_CHANGED';end if;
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
-- Default EXECUTE is PUBLIC: close every private and public entry before granting seven RPCs.
do $$declare f record;begin for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'sms_private_%' or p.proname in ('sms_transport_status','sms_enqueue','sms_job_status','sms_relay_heartbeat','sms_relay_claim','sms_relay_begin','sms_relay_finish')) loop execute 'revoke all on function '||f.signature||' from public,anon,authenticated';end loop;end$$;
grant execute on function public.sms_transport_status(),public.sms_enqueue(uuid,text,text,text,bigint,bigint,bigint,text,text,jsonb),public.sms_job_status(uuid) to authenticated;
grant execute on function public.sms_relay_heartbeat(text,uuid,text,boolean,jsonb),public.sms_relay_claim(text,uuid),public.sms_relay_begin(text,uuid,uuid,uuid),public.sms_relay_finish(text,uuid,uuid,uuid,text,text,text) to anon;
notify pgrst,'reload schema';
commit;
