-- V25: 완료한 해피콜의 늦은 답변. 수동 검토/적용 전용. 기존 환자/일정/로그 변경 없음.
begin;
set local lock_timeout = '5s';
-- V11 fail-closed clinic mapping is required. Do not redefine it here.
do $$
declare old_sub text := current_setting('request.jwt.claim.sub', true); old_claims text := current_setting('request.jwt.claims', true);
begin
  if to_regprocedure('public.current_clinic()') is null then raise exception 'V11_REQUIRED'; end if;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  if auth.uid() is not null or public.current_clinic() is not null then raise exception 'V11_REQUIRED: unmapped clinic must be NULL'; end if;
  perform set_config('request.jwt.claim.sub', coalesce(old_sub,''), true);
  perform set_config('request.jwt.claims', coalesce(old_claims,'{}'), true);
end $$;
create table if not exists public.happy_call_addenda (
  id bigint generated always as identity primary key,
  happy_call_id bigint not null references public.happy_calls(id),
  clinic text not null check (clinic in ('S','N')),
  memo text not null check (length(btrim(memo)) between 1 and 10000),
  staff_name text not null check (length(btrim(staff_name)) between 1 and 100),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists happy_call_addenda_call_idx on public.happy_call_addenda(happy_call_id,created_at,id);
alter table public.happy_call_addenda enable row level security;
revoke all on public.happy_call_addenda from public, anon, authenticated;
grant select on public.happy_call_addenda to authenticated;
drop policy if exists clinic_read on public.happy_call_addenda;
create policy clinic_read on public.happy_call_addenda for select to authenticated using (
  clinic = public.current_clinic() and exists (
    select 1 from public.happy_calls h join public.prescriptions p on p.id=h.prescription_id
      join public.patients pt on pt.id=p.patient_id
    where h.id=happy_call_id and h.clinic=public.current_clinic()
      and p.clinic=h.clinic and pt.clinic=h.clinic
  )
);
-- Only this RPC may insert. No update/delete policy or grant. No SMS, reopen or schedule writes.
create or replace function public.add_happy_call_addendum(p_happy_call_id bigint,p_memo text,p_staff_name text)
returns void language plpgsql security definer set search_path='' as $$
declare v_clinic text := public.current_clinic();
begin
  if auth.uid() is null or v_clinic is null then raise exception '병원 로그인이 필요합니다.' using errcode='42501'; end if;
  if p_memo is null or length(btrim(p_memo)) not between 1 and 10000 or p_staff_name is null or length(btrim(p_staff_name)) not between 1 and 100 then
    raise exception '추가 내용과 담당자를 확인해 주세요.' using errcode='22023';
  end if;
  perform h.id from public.happy_calls h join public.prescriptions p on p.id=h.prescription_id
    join public.patients pt on pt.id=p.patient_id
    where h.id=p_happy_call_id and h.clinic=v_clinic and p.clinic=v_clinic and pt.clinic=v_clinic
      and h.status in ('contacted','closed') for update of h;
  if not found then raise exception '이 병원에서 완료한 해피콜만 추가 기록할 수 있습니다.' using errcode='42501'; end if;
  insert into public.happy_call_addenda(happy_call_id,clinic,memo,staff_name,created_by)
    values(p_happy_call_id,v_clinic,btrim(p_memo),btrim(p_staff_name),auth.uid());
end $$;
revoke all on function public.add_happy_call_addendum(bigint,text,text) from public, anon;
grant execute on function public.add_happy_call_addendum(bigint,text,text) to authenticated;
notify pgrst, 'reload schema';
commit;
