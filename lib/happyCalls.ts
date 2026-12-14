import { getSupabase } from "./supabaseClient";
import { addDays, todayISO } from "./dates";
import { isCompletionAction, validateHappyCallAddendum } from "./happyCallRules";
import type { ContactChannel, ContactLog, HandledHappyCall, HappyCallRow, HappyCallAddendum } from "./types";

function fail(action: string, message: string): never {
  throw new Error(`${action} 실패: ${message}`);
}

export async function listOpenHappyCalls(): Promise<HappyCallRow[]> {
  const { data, error } = await getSupabase()
    .from("happy_calls")
    .select("*, prescription:prescriptions!inner(*, patient:patients!inner(*))")
    .eq("status", "pending")
    .is("prescription.patient.excluded_at", null)
    .order("due_date");
  if (error) fail("해피콜 명단", error.message);
  const rows = (data ?? []) as Omit<HappyCallRow, "prescription_seq">[];

  // 이 환자의 몇 번째 처방인지
  const patientIds = [...new Set(rows.map((r) => r.prescription.patient_id))];
  const seq = new Map<number, number>();
  if (patientIds.length > 0) {
    const { data: presc } = await getSupabase()
      .from("prescriptions")
      .select("id, patient_id, receive_date, created_at")
      .in("patient_id", patientIds)
      .order("receive_date")
      .order("created_at");
    const counter = new Map<number, number>();
    for (const p of presc ?? []) {
      const n = (counter.get(p.patient_id) ?? 0) + 1;
      counter.set(p.patient_id, n);
      seq.set(p.id, n);
    }
  }
  return rows.map((r) => ({ ...r, prescription_seq: seq.get(r.prescription_id) ?? 1 }));
}

/**
 * 처리가 끝난 해피콜(연락함·재처방·제외 등, pending이 아닌 것) + 마지막 기록(누가·언제·무엇을).
 * 달력에 "그날 한 것"을 남기려고 쓴다. 제외된 환자의 것도 기록이므로 포함한다.
 */
export async function listHandledHappyCalls(): Promise<HandledHappyCall[]> {
  const rows = await readAll<Omit<HappyCallRow, "prescription_seq">>((from, to) => getSupabase()
    .from("happy_calls")
    .select("*, prescription:prescriptions!inner(*, patient:patients!inner(*))")
    .neq("status", "pending").order("id").range(from, to), "처리한 해피콜");
  const ids = rows.map((r) => r.id);
  const last = new Map<number, ContactLog>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const logs = await readAll<ContactLog>((from, to) => getSupabase()
      .from("contact_logs")
      .select("*")
      .in("happy_call_id", ids.slice(offset, offset + 200))
      .order("created_at", { ascending: true }).order("id").range(from, to), "해피콜 기록");
    for (const l of (logs ?? []) as ContactLog[]) {
      if (!isCompletionAction(l.action)) continue; // 추가 기록·예정 변경은 최초 완료 결과를 바꾸지 않는다
      last.set(l.happy_call_id, l); // 오름차순이라 마지막 것이 남는다
    }
  }
  return rows.map((r) => ({ ...r, prescription_seq: 0, last: last.get(r.id) ?? null }));
}

export async function countOpenHappyCalls(today: string): Promise<{ today: number; overdue: number }> {
  const rows = await listOpenHappyCalls();
  return {
    today: rows.filter((r) => r.due_date === today).length,
    overdue: rows.filter((r) => r.due_date < today).length,
  };
}

async function log(
  happyCallId: number,
  action: string,
  staff: string,
  extra: { channel?: ContactChannel; memo?: string } = {},
) {
  const { error } = await getSupabase().from("contact_logs").insert({
    happy_call_id: happyCallId,
    action,
    channel: extra.channel ?? null,
    memo: extra.memo ?? null,
    staff_name: staff,
  });
  if (error) fail("기록 저장", error.message);
}

export async function markContacted(
  id: number,
  channel: ContactChannel,
  memo: string,
  staff: string,
): Promise<void> {
  const { error } = await getSupabase().from("happy_calls").update({ status: "contacted" }).eq("id", id);
  if (error) fail("연락함 처리", error.message);
  await log(id, "contacted", staff, { channel, memo });
}

export async function markMissed(id: number, staff: string): Promise<void> {
  const sb = getSupabase();
  const { data: cur, error: e0 } = await sb.from("happy_calls").select("missed_count").eq("id", id).single();
  if (e0) fail("안 받음 처리", e0.message);
  const { error } = await sb
    .from("happy_calls")
    .update({ due_date: addDays(todayISO(), 1), missed_count: (cur?.missed_count ?? 0) + 1 })
    .eq("id", id);
  if (error) fail("안 받음 처리", error.message);
  await log(id, "missed", staff);
}

export async function markRepresc(id: number, memo: string, staff: string): Promise<void> {
  const sb = getSupabase();
  const { data: hc, error: e0 } = await sb.from("happy_calls").select("prescription_id").eq("id", id).single();
  if (e0) fail("재처방 처리", e0.message);
  const pid = hc.prescription_id as number;
  await log(id, "represcribed", staff, { memo });
  const { error: e1 } = await sb
    .from("happy_calls")
    .update({ status: "closed" })
    .eq("prescription_id", pid)
    .eq("status", "pending");
  if (e1) fail("재처방 처리", e1.message);
  const { error: e2 } = await sb.from("prescriptions").update({ status: "closed" }).eq("id", pid);
  if (e2) fail("재처방 처리", e2.message);
}

export async function rescheduleHappyCall(id: number, newDate: string, staff: string): Promise<void> {
  const { error } = await getSupabase().from("happy_calls").update({ due_date: newDate }).eq("id", id);
  if (error) fail("날짜 변경", error.message);
  await log(id, "rescheduled", staff, { memo: `예정일 → ${newDate}` });
}

export async function resetHappyCallDate(id: number, staff: string): Promise<void> {
  const sb = getSupabase();
  const { data, error: e0 } = await sb.from("happy_calls").select("auto_due_date").eq("id", id).single();
  if (e0) fail("자동값 복원", e0.message);
  await rescheduleHappyCall(id, data.auto_due_date as string, staff);
}

/** 읽기만 하는 완료 상세. 공용 행이 어느 화면에 있어도 같은 기록을 보여 준다. */
export async function getHappyCallCompletion(id: number): Promise<{ last: ContactLog | null; addenda: HappyCallAddendum[] }> {
  const sb = getSupabase();
  const [logs, notes] = await Promise.all([
    readAll<ContactLog>((from, to) => sb.from("contact_logs").select("*").eq("happy_call_id", id).order("created_at").order("id").range(from, to), "완료 기록"),
    readAll<HappyCallAddendum>((from, to) => sb.from("happy_call_addenda").select("*").eq("happy_call_id", id).order("created_at").order("id").range(from, to), "추가 기록"),
  ]);
  const completed = logs.filter((l) => isCompletionAction(l.action));
  return { last: completed.at(-1) ?? null, addenda: notes };
}

/** V25 RPC: 서버가 병원·완료 상태를 확인하고 추가 기록만 INSERT한다. */
export async function addHappyCallAddendum(id: number, memo: string, staff: string): Promise<void> {
  const input = validateHappyCallAddendum(memo, staff);
  const { error } = await getSupabase().rpc("add_happy_call_addendum", {
    p_happy_call_id: id, p_memo: input.memo, p_staff_name: input.staff,
  });
  if (error) fail("추가 기록 저장", error.message);
}

export type CompletedHappyCallRow = HandledHappyCall & { addenda: HappyCallAddendum[] };
export async function listCompletedHappyCalls(): Promise<CompletedHappyCallRow[]> {
  const [rows, notes] = await Promise.all([
    listHandledHappyCalls(),
    readAll<HappyCallAddendum>((from, to) => getSupabase().from("happy_call_addenda").select("*").order("id").range(from, to), "추가 기록"),
  ]);
  const byCall = new Map<number, HappyCallAddendum[]>();
  for (const n of notes) byCall.set(n.happy_call_id, [...(byCall.get(n.happy_call_id) ?? []), n]);
  return rows.map((r) => ({ ...r, addenda: byCall.get(r.id) ?? [] }));
}

async function readAll<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, action: string): Promise<T[]> {
  const rows: T[] = [];
  const size = 200;
  for (let from = 0; ; from += size) {
    const { data, error } = await query(from, from + size - 1);
    if (error) fail(action, error.message);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < size) return rows;
  }
}
