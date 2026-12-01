"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import AuthGate from "@/components/AuthGate";
import AppHeader from "@/components/AppHeader";
import StaffSelect from "@/components/StaffSelect";
import NotifyBodyEditor from "@/components/NotifyBodyEditor";
import {
  clearOverride,
  createAppointment,
  deleteAppointment,
  getSettings,
  listOverrides,
  listRange,
  saveSettings,
  setOverride,
  setStatus,
  updateAppointment,
} from "@/lib/appointments";
import { KIND_LABEL, SOURCE_LABEL, STATUS_LABEL, countByDay, dateKo, dayHours, defaultNotifyBody, renderAppointmentTemplate, parseNaverPaste, slotLoad, slotsOf } from "@/lib/appointmentRules";
import { fetchCurrentClinic, type ClinicCode } from "@/lib/clinic";
import { autoNotify } from "@/lib/appointmentNotify";
import { automationBookingMessage, getAppointmentAutomationStatus, type AppointmentAutomationStatus, type AutomationIntentState } from "@/lib/appointmentAutomation";
import { selectedBookingPatient } from "@/lib/appointmentBooking";
import { appointmentPhoneForStorage } from "@/lib/appointmentPhone";
import AppointmentSmsSend from "@/components/AppointmentSmsSend";
import { DEFAULT_REMIND_BODY } from "@/lib/appointmentNotifyRules";
import { firstDayISO, isInMonth, lastDayISO, monthGrid, monthLabel, shiftMonth, yearMonthOf, type YearMonth } from "@/lib/calendarRules";
import { addDays, todayISO } from "@/lib/dates";
import { holidayLabel } from "@/lib/holidays";
import { listPatients } from "@/lib/patients";
import { maskPhone } from "@/lib/phone";
import { conditionLabel } from "@/lib/conditions";
import { STAFF_NAMES, loadLastStaff, saveLastStaff, type StaffName } from "@/lib/staff";
import type { Appointment, AppointmentKind, AppointmentSettings, ClinicDayOverride, Patient } from "@/lib/types";

const BTN = "rounded border border-stone-300 bg-white px-3 py-1.5 text-sm";
const PRIMARY = "rounded bg-stone-900 px-3 py-1.5 text-sm text-white disabled:opacity-50";
const IN = "h-8 rounded border border-stone-300 px-2 text-sm";
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

type Banner = { patientId: number | null; name: string; entryId: number | null; happyCallId: number | null } | null;

/** 빈 자리를 눌렀을 때 뜨는 작은 창 */
function BookBox({
  day, time, kind, patients, staff, preset, onDone, onCancel, full,
}: {
  day: string; time: string; kind: AppointmentKind; patients: Patient[]; staff: StaffName;
  preset: Banner; onDone: (a: Appointment, smsError: string | null, smsStatus: string | null, intentState: AutomationIntentState | "unavailable" | null) => void; onCancel: () => void; full: boolean;
}) {
  const [name, setName] = useState(preset?.name ?? "");
  const [patientId, setPatientId] = useState<number | null>(preset?.patientId ?? null);
  const [phone, setPhone] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const same = trimmed ? patients.filter((p) => p.name === trimmed) : [];
  const linked = selectedBookingPatient(patients, patientId);

  async function save() {
    setError(null);
    setBusy(true);
    try {
      const appointmentPhone = linked ? linked.phone : phone || null;
      const recipientVerified = !!(linked || phone.trim()) && appointmentPhoneForStorage(appointmentPhone).automaticEligible;
      const a = await createAppointment({
        day, time, kind,
        patient_id: linked?.id ?? null,
        patient_name: trimmed,
        phone: appointmentPhone,
        sms_recipient_verified: recipientVerified,
        source: preset?.happyCallId ? "happycall" : preset?.entryId ? "ledger" : "desk",
        memo,
        happy_call_id: preset?.happyCallId ?? null,
        ledger_entry_id: preset?.entryId ?? null,
        staff_name: staff,
      });
      // The INSERT creates any eligible durable intent. This follow-up is read-only and never sends directly.
      let saved = a;
      let smsError: string | null = null;
      let smsStatus: string | null = null;
      let intentState: AutomationIntentState | "unavailable" | null = null;
      try {
        const checked = await autoNotify(a);
        saved = checked.appointment;
        const outcome = automationBookingMessage(checked.status);
        const phoneSafety = appointmentPhoneForStorage(a.phone);
        smsStatus = phoneSafety.automaticEligible ? outcome.detail : `예약이 저장되었습니다. ${phoneSafety.exclusionReason} 자동 SMS 대상에서 제외되었습니다.`;
        smsError = outcome.error;
        intentState = checked.status.confirmation?.state ?? "not_requested";
      } catch (e) {
        smsError = (e as Error).message;
        intentState = "unavailable";
      }
      onDone(saved, smsError, smsStatus, intentState);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-[#16863b] bg-white p-3 text-sm shadow">
      <p className="font-bold">
        {dateKo(day)} {time} · {KIND_LABEL[kind]}
        {full && <span className="ml-2 text-xs text-red-700">이 칸은 꽉 찼지만 그래도 잡습니다</span>}
      </p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="text-[11px] text-stone-500">이름 (두세 글자 치면 환자 목록에서 찾음)</span>
          <input
            list="appt-patients"
            value={name}
            onChange={(e) => { setName(e.target.value); setPatientId(null); }}
            autoFocus
            autoComplete="off"
            className={`${IN} block w-44 ${linked ? "border-[#16863b]" : ""}`}
          />
          <datalist id="appt-patients">
            {patients.map((p) => (
              <option key={p.id} value={p.name}>{`${maskPhone(p.phone)} · ${conditionLabel(p.condition)}`}</option>
            ))}
          </datalist>
        </label>
        {!linked && (
          <label className="block">
            <span className="text-[11px] text-stone-500">연락처 (선택, 안내 문자용)</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" placeholder="01012345678" className={`${IN} block w-36`} />
          </label>
        )}
        <label className="block">
          <span className="text-[11px] text-stone-500">메모</span>
          <input value={memo} onChange={(e) => setMemo(e.target.value)} className={`${IN} block w-44`} />
        </label>
        <button type="button" onClick={save} disabled={busy || !trimmed} className={PRIMARY}>{busy ? "저장 중…" : "예약 잡기"}</button>
        <button type="button" onClick={onCancel} className={BTN}>닫기</button>
      </div>
      {same.length > 0 && !patientId && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-stone-500">같은 이름의 등록환자가 {same.length}명입니다. 연결하려면 직접 고르세요. 고르지 않으면 새 예약 연락처를 입력합니다.</span>
          {same.map((p) => (
            <button key={p.id} type="button" onClick={() => setPatientId(p.id)} className="rounded border border-stone-300 px-2 py-0.5">{p.name} · {maskPhone(p.phone)}</button>
          ))}
        </div>
      )}
      {linked && <p className="mt-1 text-xs text-[#16863b]">환자 연결됨 · {maskPhone(linked.phone)} · {conditionLabel(linked.condition)}</p>}
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}

function Board() {
  const router = useRouter();
  const params = useSearchParams();
  const today = todayISO();
  const [clinic, setClinic] = useState<ClinicCode>("S");
  const [day, setDay] = useState(() => todayISO());
  const [month, setMonth] = useState<YearMonth>(() => yearMonthOf(todayISO()));
  const [appts, setAppts] = useState<Appointment[]>([]);
  const [overrides, setOverrides] = useState<ClinicDayOverride[]>([]);
  const [settings, setSettings] = useState<AppointmentSettings | null>(null);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [staff, setStaff] = useState<StaffName>(() => (typeof window === "undefined" ? STAFF_NAMES[0] : loadLastStaff()));
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ time: string; kind: AppointmentKind; full: boolean } | null>(null);
  const [justBooked, setJustBooked] = useState<Appointment | null>(null);
  const [smsError, setSmsError] = useState<string | null>(null);
  const [smsStatus, setSmsStatus] = useState<string | null>(null);
  const [smsIntentState, setSmsIntentState] = useState<AutomationIntentState | "unavailable" | null>(null);
  const [automationHealth, setAutomationHealth] = useState<AppointmentAutomationStatus | null>(null);
  const [automationHealthError, setAutomationHealthError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [showOverride, setShowOverride] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  /** 예약 안내 문구 고치기 창 (샘들이 예약 화면에서 바로 고칠 수 있게, 사용자 2026-11-04) */
  const [editNotify, setEditNotify] = useState(false);
  const [showNaver, setShowNaver] = useState(false);
  const [naverText, setNaverText] = useState("");
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const banner: Banner = useMemo(() => {
    const forId = params.get("for");
    const name = params.get("name");
    if (!forId && !name) return null;
    return { patientId: forId ? Number(forId) : null, name: name ?? "", entryId: params.get("entry") ? Number(params.get("entry")) : null, happyCallId: params.get("hc") ? Number(params.get("hc")) : null };
  }, [params]);
  const bannerName = banner ? (banner.name || patients.find((p) => p.id === banner.patientId)?.name || "") : "";

  const monthFrom = firstDayISO(month);
  const monthTo = lastDayISO(month);
  const load = useCallback(() => {
    const from = addDays(monthFrom, -7);
    const to = addDays(monthTo, 7);
    Promise.all([listRange(from, to), listOverrides(from, to)])
      .then(([a, o]) => {
        setAppts(a);
        setOverrides(o);
        setLoadedKey(`${monthFrom}`);
      })
      .catch((e: Error) => setError(e.message));
  }, [monthFrom, monthTo]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    Promise.all([getSettings(), listPatients(), fetchCurrentClinic()])
      .then(([s, p, c]) => {
        setSettings(s);
        setPatients(p);
        setClinic(c);
        return getAppointmentAutomationStatus(undefined, c);
      })
      .then((status) => setAutomationHealth(status))
      .catch((e: Error) => setAutomationHealthError(e.message));
  }, []);

  const changed = () => {
    saveLastStaff(staff);
    load();
  };
  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      changed();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const s: AppointmentSettings = settings ?? { clinic, slot_minutes: 30, consult_per_slot: 1, treatment_per_slot: 3, notify_body: defaultNotifyBody(clinic), auto_notify: false, remind_enabled: false, remind_body: DEFAULT_REMIND_BODY };
  const overrideOf = (iso: string) => overrides.find((o) => o.day === iso) ?? null;
  const hours = dayHours(day, clinic, overrideOf(day));
  const slots = slotsOf(hours, s.slot_minutes);
  const dayAppts = appts.filter((a) => a.day === day);
  const counts = countByDay(appts);
  const live = dayAppts.filter((a) => a.status !== "cancelled");
  const consultN = live.filter((a) => a.kind === "consult").length;

  const notifyText = (a: Appointment) => renderAppointmentTemplate(s.notify_body, a, a.clinic);

  function pickDay(iso: string) {
    setDay(iso);
    setBooking(null);
    setEditing(null);
    if (!isInMonth(iso, month)) setMonth(yearMonthOf(iso));
  }

  return (
    <main className="mx-auto max-w-7xl space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => pickDay(addDays(day, -1))} className={BTN} aria-label="전날">◀</button>
          <h1 className="text-xl font-bold">{dateKo(day)} 예약</h1>
          <button type="button" onClick={() => pickDay(addDays(day, 1))} className={BTN} aria-label="다음 날">▶</button>
          {day !== today && <button type="button" onClick={() => pickDay(today)} className="text-sm text-stone-500 underline">오늘</button>}
          <span className="text-xs text-stone-500">
            예약 {live.length}명 (상담 {consultN} · 침 {live.length - consultN}) · 내원 {live.filter((a) => a.status === "arrived").length} · 노쇼 {dayAppts.filter((a) => a.status === "noshow").length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={`${BTN} border-[#06478f] text-[#06366f]`} onClick={() => setShowNaver((v) => !v)}>N 네이버 붙여넣기</button>
          <button type="button" className={BTN} onClick={() => setShowSettings((v) => !v)}>설정 (간격·안내 문구)</button>
          <div className="w-36"><StaffSelect value={staff} onChange={setStaff} /></div>
        </div>
      </div>

      {banner && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#16863b] bg-[#f0f7f3] px-3 py-2 text-sm">
          <b className="text-[#0f3d23]">{bannerName || "환자"}님 다음 예약 잡는 중</b>
          <span className="text-stone-600">— 달력에서 날짜, 시간표에서 빈 자리를 누르면 그 자리로 잡힙니다.</span>
          <button type="button" className={`${BTN} ml-auto`} onClick={() => router.push(banner.entryId ? "/ledger" : banner.happyCallId ? "/happy-calls" : "/appointments")}>
            취소하고 돌아가기
          </button>
        </div>
      )}

      {error && <p className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-700">{error}</p>}

      {showSettings && settings && (
        <SettingsBox settings={settings} automationHealth={automationHealth} automationHealthError={automationHealthError} onSaved={(ns) => { setSettings(ns); setShowSettings(false); }} onClose={() => setShowSettings(false)} />
      )}

      {showNaver && (
        <NaverBox text={naverText} setText={setNaverText} patients={patients} staff={staff} onDone={() => { setShowNaver(false); setNaverText(""); changed(); }} onClose={() => setShowNaver(false)} />
      )}

      <div className="grid gap-3 lg:grid-cols-[300px_minmax(0,1fr)_300px]">
        {/* 달력 */}
        <section className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
          <div className="mb-1 flex items-center justify-between">
            <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} className="rounded border border-stone-300 px-2 text-xs" aria-label="지난 달">◀</button>
            <b>{monthLabel(month)}</b>
            <button type="button" onClick={() => setMonth(shiftMonth(month, 1))} className="rounded border border-stone-300 px-2 text-xs" aria-label="다음 달">▶</button>
          </div>
          <div className="grid grid-cols-7 text-center text-[10px] text-stone-500">
            {WEEKDAYS.map((w, i) => (
              <div key={w} className={i === 0 ? "text-red-600" : i === 6 ? "text-blue-700" : ""}>{w}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {monthGrid(month).flat().map((iso) => {
              const inMonth = isInMonth(iso, month);
              const h = dayHours(iso, clinic, overrideOf(iso));
              const ov = overrideOf(iso);
              const n = counts.get(iso) ?? 0;
              const sel = iso === day;
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => pickDay(iso)}
                  className={`flex min-h-11 flex-col items-center rounded border px-0.5 py-0.5 text-xs ${
                    sel ? "border-2 border-[#16863b] bg-[#f0f7f3] font-bold" : ov ? "border-amber-600 bg-amber-50" : h.open ? "border-stone-200 bg-white" : "border-stone-100 bg-stone-100 text-stone-400"
                  } ${inMonth ? "" : "opacity-40"}`}
                  title={h.note ?? (h.open ? "" : "휴진")}
                >
                  <span className={iso === today ? "rounded-full bg-[#16863b] px-1.5 text-white" : ""}>{Number(iso.slice(8))}</span>
                  <span className="text-[10px] text-stone-500">{h.open ? (n > 0 ? n : " ") : (holidayLabel(iso) ? holidayLabel(iso)!.slice(0, 4) : "휴진")}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-stone-500">날짜 아래 숫자 = 예약 수. 회색 = 휴진, 주황 = 그날만 바꾼 날. 누르면 오른쪽 시간표가 그날로 바뀝니다.</p>
          <button type="button" className={`${BTN} mt-2 w-full`} onClick={() => setShowOverride((v) => !v)}>
            {dateKo(day)} 진료 바꾸기 (휴진 ↔ 진료)
          </button>
          {showOverride && (
            <OverrideBox day={day} current={overrideOf(day)} open={hours.open} onDone={() => { setShowOverride(false); changed(); }} onClose={() => setShowOverride(false)} />
          )}
        </section>

        {/* 시간표 */}
        <section className="min-w-0 rounded-lg border border-stone-200 bg-white">
          <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-[11px] font-bold text-stone-500">
            <span className="w-12">시간</span>
            <span className="w-52">초진·약상담 ({s.slot_minutes}분에 {s.consult_per_slot}명)</span>
            <span>침치료 ({s.slot_minutes}분에 {s.treatment_per_slot}명)</span>
            {hours.note && <span className="ml-auto font-normal text-amber-800">{hours.note}</span>}
          </div>
          {loadedKey === null ? (
            <p className="p-4 text-sm text-stone-500">불러오는 중…</p>
          ) : !hours.open ? (
            <p className="p-6 text-center text-sm text-stone-500">{dateKo(day)}은 휴진입니다{hours.note ? ` (${hours.note})` : ""}. 진료하려면 왼쪽 아래 [진료 바꾸기].</p>
          ) : (
            slots.map((t, idx) => {
              const lo = slotLoad(dayAppts, t, s);
              const here = dayAppts.filter((a) => a.time === t && a.status !== "cancelled");
              const lunchBefore = hours.lunchStart && idx > 0 && slots[idx - 1] < hours.lunchStart && t >= hours.lunchStart;
              return (
                <div key={t}>
                  {lunchBefore && <div className="border-t border-stone-100 bg-stone-50 px-3 py-1 text-xs text-stone-400">점심시간 {hours.lunchStart} ~ {hours.lunchEnd}</div>}
                  <div className="flex min-h-10 items-center gap-2 border-t border-stone-100 px-3 py-1.5 text-sm">
                    <span className="w-12 text-stone-500">{t}</span>
                    <span className="flex w-52 flex-wrap gap-1">
                      {here.filter((a) => a.kind === "consult").map((a) => <Chip key={a.id} a={a} onClick={() => setEditing(a)} consult />)}
                      {!lo.consultFull ? (
                        <button type="button" onClick={() => setBooking({ time: t, kind: "consult", full: false })} className="rounded border border-dashed border-amber-600 px-2 py-0.5 text-xs text-amber-800 hover:bg-amber-50">+ 빈 자리</button>
                      ) : (
                        <button type="button" onClick={() => setBooking({ time: t, kind: "consult", full: true })} className="rounded px-1 text-[10px] text-red-700 underline" title="꽉 찼지만 잡기">꽉 참 · 그래도</button>
                      )}
                    </span>
                    <span className="flex flex-wrap items-center gap-1">
                      {here.filter((a) => a.kind === "treatment").map((a) => <Chip key={a.id} a={a} onClick={() => setEditing(a)} />)}
                      {Array.from({ length: Math.max(0, lo.treatmentMax - lo.treatment) }).map((_, i) => (
                        <button key={i} type="button" onClick={() => setBooking({ time: t, kind: "treatment", full: false })} className="rounded-full border border-dashed border-stone-400 px-2 py-0.5 text-xs text-stone-500 hover:bg-stone-50">+ 빈 자리</button>
                      ))}
                      {lo.treatmentFull && (
                        <button type="button" onClick={() => setBooking({ time: t, kind: "treatment", full: true })} className="px-1 text-[10px] text-red-700 underline">침 {lo.treatment}/{lo.treatmentMax} · 그래도</button>
                      )}
                    </span>
                  </div>
                  {booking && booking.time === t && (
                    <div className="px-3 pb-2">
                      <BookBox
                        day={day} time={t} kind={booking.kind} full={booking.full} patients={patients} staff={staff} preset={banner}
                        onDone={(a, err, status, intentState) => {
                          setBooking(null);
                          setJustBooked(a);
                          setSmsError(err);
                          setSmsStatus(status);
                          setSmsIntentState(intentState);
                          saveLastStaff(staff);
                          load();
                          if (banner) router.replace("/appointments");
                        }}
                        onCancel={() => setBooking(null)}
                      />
                    </div>
                  )}
                  {editing && editing.time === t && (
                    <div className="px-3 pb-2">
                      <EditBox
                        a={editing}
                        staff={staff}
                        notify={notifyText(editing)}
                        notifyBody={settings?.notify_body ?? ""}
                        onNotifySaved={(body) => settings && setSettings({ ...settings, notify_body: body })}
                        onChanged={() => { setEditing(null); changed(); }}
                        onClose={() => setEditing(null)}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
          <p className="border-t border-stone-200 px-3 py-2 text-[11px] text-stone-500">
            빈 자리를 누르면 그 시간·그 종류로 잡힙니다. 칸을 누르면 고치거나 상태를 바꿉니다. N 네이버 · 해 해피콜에서 · 수 수납 뒤 다음 예약.
          </p>
        </section>

        {/* 올 사람 */}
        <section className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
          <h2 className="font-bold">{dateKo(day)} 올 사람 {live.length}명</h2>
          <ul className="mt-2 space-y-1">
            {dayAppts.map((a) => {
              const done = a.status === "arrived";
              const bad = a.status === "noshow" || a.status === "cancelled";
              return (
                <li key={a.id} className={`flex items-center gap-2 rounded px-2 py-1.5 text-xs ${done ? "bg-stone-200 text-stone-500" : bad ? "border border-red-200 bg-red-50 text-red-700" : "border border-stone-200"}`}>
                  <span className="w-10">{a.time}</span>
                  <span className={`min-w-0 flex-1 truncate ${bad ? "line-through" : ""}`}>
                    {a.patient_name} · {KIND_LABEL[a.kind]} {a.source !== "desk" && <b>{SOURCE_LABEL[a.source]}</b>}
                  </span>
                  {a.status === "booked" ? (
                    <>
                      <button type="button" className="rounded bg-[#16863b] px-2 py-0.5 text-[11px] font-bold text-white" onClick={() => run(async () => { await setStatus(a.id, "arrived", staff); router.push(`/ledger?name=${encodeURIComponent(a.patient_name)}&appt=${a.id}${a.patient_id ? `&pid=${a.patient_id}` : ""}`); })}>내원</button>
                      <button type="button" className="rounded border border-stone-300 px-1.5 py-0.5 text-[11px]" onClick={() => run(() => setStatus(a.id, "noshow", staff))}>노쇼</button>
                      <button type="button" className="rounded border border-stone-300 px-1.5 py-0.5 text-[11px]" onClick={() => run(() => setStatus(a.id, "cancelled", staff))}>취소</button>
                    </>
                  ) : (
                    <span>{STATUS_LABEL[a.status]}{a.ledger_entry_id ? " · 수납 끝" : ""}</span>
                  )}
                </li>
              );
            })}
            {dayAppts.length === 0 && <li className="text-xs text-stone-400">예약이 없습니다.</li>}
          </ul>
          <p className="mt-3 rounded bg-[#f0f7f3] p-2 text-[11px] text-[#0f3d23]">[내원]을 누르면 오늘 장부로 가서 새 줄에 이름이 미리 들어갑니다.</p>
        </section>
      </div>

      {justBooked && (
        <section className="flex flex-wrap items-center gap-3 rounded-lg border border-[#16863b] bg-white p-3 text-sm">
          <b className="text-[#0f3d23]">잡혔습니다 · {justBooked.patient_name} · {dateKo(justBooked.day)} {justBooked.time} {KIND_LABEL[justBooked.kind]}</b>
          <span className="min-w-[280px] flex-1 rounded bg-stone-50 px-3 py-1.5">{notifyText(justBooked)}</span>
          <span className={smsError ? "basis-full text-xs text-red-700" : "rounded bg-[#f0f7f3] px-2 py-1 text-xs font-bold text-[#0f3d23]"}>{smsStatus ?? "예약이 저장되었습니다. 자동 SMS 상태를 확인하는 중입니다."}</span>
          {smsError && <span className="basis-full text-xs text-red-700">자동 SMS 상태: {smsError}</span>}
          {smsIntentState !== "queued" && smsIntentState !== "pending" && smsIntentState !== "claimed" && smsIntentState !== "sending" && smsIntentState !== "accepted" && smsIntentState !== "unknown" && smsIntentState !== "unavailable" && (
            <AppointmentSmsSend key={justBooked.id} appointment={justBooked} text={notifyText(justBooked)} staff={staff} onSent={() => { load(); }} />
          )}
          <button type="button" className={BTN} onClick={() => { navigator.clipboard?.writeText(notifyText(justBooked)).catch(() => undefined); }}>복사</button>
          <button type="button" className="text-xs underline" onClick={() => setEditNotify((v) => !v)}>문구 고치기</button>
          <button type="button" className="text-xs text-stone-500 underline" onClick={() => setJustBooked(null)}>닫기</button>
          {banner?.entryId && <Link href="/ledger" className="text-xs underline">장부로 돌아가기</Link>}
          {editNotify && settings && (
            <div className="basis-full">
              <NotifyBodyEditor initial={settings.notify_body} onSaved={(body) => setSettings({ ...settings, notify_body: body })} onClose={() => setEditNotify(false)} />
            </div>
          )}
        </section>
      )}
    </main>
  );
}

function Chip({ a, onClick, consult }: { a: Appointment; onClick: () => void; consult?: boolean }) {
  const done = a.status === "arrived";
  const bad = a.status === "noshow";
  const base = done ? "border-stone-400 bg-stone-200 text-stone-500" : bad ? "border-red-600 bg-red-50 text-red-700 line-through" : consult ? "border-amber-600 bg-amber-50 font-bold text-amber-900" : "border-stone-400 bg-white";
  return (
    <button type="button" onClick={onClick} className={`rounded${consult ? "" : "-full"} border px-2 py-0.5 text-xs ${base}`} title={a.memo ?? ""}>
      {a.patient_name}
      {done && " ✓"}
      {a.source !== "desk" && <b className="ml-1 text-[10px]">{SOURCE_LABEL[a.source]}</b>}
    </button>
  );
}

function EditBox({ a, staff, notify, notifyBody, onNotifySaved, onChanged, onClose }: { a: Appointment; staff: StaffName; notify: string; notifyBody: string; onNotifySaved: (body: string) => void; onChanged: () => void; onClose: () => void }) {
  /** 문구 고치기 창은 단추 바로 아래에 (위쪽에 뜨면 안 보여서 안 되는 줄 안다 — 2026-11-04) */
  const [editNotify, setEditNotify] = useState(false);
  const [day, setDay] = useState(a.day);
  const [time, setTime] = useState(a.time);
  const [kind, setKind] = useState<AppointmentKind>(a.kind);
  const [name, setName] = useState(a.patient_name);
  const [memo, setMemo] = useState(a.memo ?? "");
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="rounded-lg border border-stone-300 bg-white p-3 text-sm shadow">
      <div className="flex flex-wrap items-end gap-2">
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={IN} />
        <input value={time} onChange={(e) => setTime(e.target.value)} className={`${IN} w-20`} placeholder="HH:MM" />
        <select value={kind} onChange={(e) => setKind(e.target.value as AppointmentKind)} className={IN}>
          <option value="consult">약상담</option>
          <option value="treatment">침치료</option>
        </select>
        <input value={name} onChange={(e) => setName(e.target.value)} className={`${IN} w-32`} />
        <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="메모" className={`${IN} w-40`} />
        <button type="button" className={PRIMARY} onClick={() => run(() => updateAppointment(a.id, { day, time, kind, patient_name: name.trim() || a.patient_name, memo: memo.trim() || null }))}>저장</button>
        <button type="button" className={BTN} onClick={onClose}>닫기</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-stone-500">{STATUS_LABEL[a.status]} · {SOURCE_LABEL[a.source] === "N" ? "네이버" : a.source === "happycall" ? "해피콜에서" : a.source === "ledger" ? "수납 뒤" : "접수실"} · {a.staff_name}{a.notified_at ? ` · 안내 보냄(${a.notify_note ?? ""})` : ""}</span>
        {a.status !== "booked" && <button type="button" className="underline" onClick={() => run(() => setStatus(a.id, "booked", staff))}>예약으로 되돌리기</button>}
        {a.status === "booked" && <button type="button" className="underline" onClick={() => run(() => setStatus(a.id, "cancelled", staff))}>취소</button>}
        {a.patient_id && <Link href={`/patients/${a.patient_id}`} className="underline">환자 상세</Link>}
        <button type="button" className="ml-auto text-red-700 underline" onClick={() => { if (window.confirm("이 예약을 지울까요?")) run(() => deleteAppointment(a.id)); }}>지우기</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 rounded bg-stone-50 p-2 text-xs">
        <span className="min-w-[240px] flex-1">{notify}</span>
        <AppointmentSmsSend key={a.id} appointment={a} text={notify} staff={staff} onSent={onChanged} />
        <button type="button" className={BTN} onClick={() => { navigator.clipboard?.writeText(notify).catch(() => undefined); }}>복사</button>
        <button type="button" className="underline" onClick={() => setEditNotify((v) => !v)}>문구 고치기</button>
      </div>
      {editNotify && (
        <div className="mt-2">
          <NotifyBodyEditor initial={notifyBody} onSaved={onNotifySaved} onClose={() => setEditNotify(false)} />
        </div>
      )}
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}

function OverrideBox({ day, current, open, onDone, onClose }: { day: string; current: ClinicDayOverride | null; open: boolean; onDone: () => void; onClose: () => void }) {
  const [willOpen, setWillOpen] = useState(!open);
  const [start, setStart] = useState(current?.start_time ?? "09:30");
  const [end, setEnd] = useState(current?.end_time ?? "18:00");
  const [lunch, setLunch] = useState(!!(current?.lunch_start ?? true));
  const [memo, setMemo] = useState(current?.memo ?? "");
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setError(null);
    try {
      await setOverride({ day, open: willOpen, start_time: willOpen ? start : null, end_time: willOpen ? end : null, lunch_start: willOpen && lunch ? "13:00" : null, lunch_end: willOpen && lunch ? "14:00" : null, memo: memo.trim() || null });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="mt-2 space-y-2 rounded border border-amber-600 bg-amber-50 p-2 text-xs">
      <p>{dateKo(day)}은 지금 <b>{open ? "진료" : "휴진"}</b>입니다. 이날만 바꿉니다.</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setWillOpen(true)} className={`rounded border px-2 py-1 ${willOpen ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white"}`}>진료</button>
        <button type="button" onClick={() => setWillOpen(false)} className={`rounded border px-2 py-1 ${!willOpen ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 bg-white"}`}>휴진</button>
      </div>
      {willOpen && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input value={start} onChange={(e) => setStart(e.target.value)} className="h-7 w-16 rounded border border-stone-300 px-1" /> ~
          <input value={end} onChange={(e) => setEnd(e.target.value)} className="h-7 w-16 rounded border border-stone-300 px-1" />
          <label className="flex items-center gap-1"><input type="checkbox" checked={lunch} onChange={(e) => setLunch(e.target.checked)} /> 점심 13~14</label>
        </div>
      )}
      <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="메모 (예: 개천절 대신 진료)" className="h-7 w-full rounded border border-stone-300 px-2" />
      <div className="flex gap-2">
        <button type="button" className={PRIMARY} onClick={save}>저장</button>
        {current && <button type="button" className={BTN} onClick={async () => { try { await clearOverride(day); onDone(); } catch (e) { setError((e as Error).message); } }}>원래대로</button>}
        <button type="button" className={BTN} onClick={onClose}>닫기</button>
      </div>
      {error && <p className="text-red-700">{error}</p>}
    </div>
  );
}

function SettingsBox({ settings, automationHealth, automationHealthError, onSaved, onClose }: { settings: AppointmentSettings; automationHealth: AppointmentAutomationStatus | null; automationHealthError: string | null; onSaved: (s: AppointmentSettings) => void; onClose: () => void }) {
  const [slot, setSlot] = useState(settings.slot_minutes);
  const [consult, setConsult] = useState(settings.consult_per_slot);
  const [treat, setTreat] = useState(settings.treatment_per_slot);
  const [body, setBody] = useState(settings.notify_body);
  const [auto, setAuto] = useState(settings.auto_notify);
  const [remind, setRemind] = useState(settings.remind_enabled);
  const [remindBody, setRemindBody] = useState(settings.remind_body);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="rounded-lg border border-stone-300 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block"><span className="text-[11px] text-stone-500">칸 간격(분)</span>
          <select value={slot} onChange={(e) => setSlot(Number(e.target.value))} className={`${IN} block`}><option value={15}>15</option><option value={30}>30</option></select></label>
        <label className="block"><span className="text-[11px] text-stone-500">한 칸 상담</span><input type="number" min={0} value={consult} onChange={(e) => setConsult(Number(e.target.value))} className={`${IN} block w-16`} /></label>
        <label className="block"><span className="text-[11px] text-stone-500">한 칸 침</span><input type="number" min={0} value={treat} onChange={(e) => setTreat(Number(e.target.value))} className={`${IN} block w-16`} /></label>
      </div>
      <label className="mt-2 block"><span className="text-[11px] text-stone-500">예약 안내 문구 — 자리표 {"{이름} {병원} {날짜} {시간} {월} {일} {요일} {전화번호}"}</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} className="w-full rounded border border-stone-300 px-2 py-1 text-sm" /></label>
      <p className="mt-1 whitespace-pre-wrap rounded bg-stone-50 px-3 py-2 text-xs">{renderAppointmentTemplate(body, { patient_name: "홍길동", day: todayISO(), time: "16:30" }, settings.clinic)}</p>
      <p className="text-[11px] text-stone-500">예시입니다. 실제 문자는 예약마다 그 환자·그 날짜·그 시간으로 나갑니다.</p>
      <button type="button" className="mt-1 text-xs underline" onClick={() => setBody(defaultNotifyBody(settings.clinic))}>기본 문구로 되돌리기</button>
      <div className="mt-3 space-y-2 rounded border border-stone-200 bg-stone-50 p-2">
        <p className="text-[11px] font-bold text-stone-600">자동 안내 문자</p>
        <p className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">자동 문자는 새로 저장하는 예약만 대상이며, 병원 PC 중계기가 계속 켜져 있고 발신번호 확인이 유지되어야 처리됩니다. 과거 예약은 소급 발송하지 않습니다.</p>
        {automationHealth ? <p className="text-[11px] text-stone-600">중계기 상태: {automationHealth.device_online ? "온라인" : "오프라인"} · 발신번호 {automationHealth.sender_verified ? "확인됨" : "미확인"} · 자동화 {automationHealth.auto_enabled ? "켜짐" : "꺼짐"}{automationHealth.notice ? ` · ${automationHealth.notice}` : ""}</p> : <p className="text-[11px] text-red-700">중계기 상태를 확인하지 못했습니다. 자동 발송은 안전하게 진행되지 않습니다.{automationHealthError ? ` (${automationHealthError})` : ""}</p>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> 예약이 잡히면 바로 확인 문자 보내기 <span className="text-[11px] text-stone-500">(접수실에서 잡은 것만, 네이버 예약은 네이버가 보냄)</span></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={remind} onChange={(e) => setRemind(e.target.checked)} /> 전날 오후 5시에 리마인더 보내기 <span className="text-[11px] text-stone-500">(내일 예약 전원)</span></label>
        <label className="block"><span className="text-[11px] text-stone-500">리마인더 문구 — 자리표 {"{이름} {병원} {날짜} {시간} {월} {일} {요일} {전화번호}"}</span>
          <textarea value={remindBody} onChange={(e) => setRemindBody(e.target.value)} rows={2} className="w-full rounded border border-stone-300 px-2 py-1 text-sm" /></label>
        <p className="text-[11px] text-stone-500">문자 업체 키와 발신번호가 등록되어 있어야 실제로 나갑니다. 보낸 것은 모두 [현황] 아래 문자 장부에 남습니다.</p>
      </div>
      <div className="mt-2 flex gap-2">
        <button type="button" className={PRIMARY} onClick={async () => { const patch = { slot_minutes: slot, consult_per_slot: consult, treatment_per_slot: treat, notify_body: body, auto_notify: auto, remind_enabled: remind, remind_body: remindBody }; try { await saveSettings(patch); onSaved({ ...settings, ...patch }); } catch (e) { setError((e as Error).message); } }}>저장</button>
        <button type="button" className={BTN} onClick={onClose}>닫기</button>
      </div>
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </section>
  );
}

function NaverBox({ text, setText, patients, staff, onDone, onClose }: { text: string; setText: (s: string) => void; patients: Patient[]; staff: StaffName; onDone: () => void; onClose: () => void }) {
  const rows = useMemo(() => parseNaverPaste(text), [text]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function importAll() {
    setBusy(true);
    setError(null);
    let ok = 0;
    const fails: string[] = [];
    for (const r of rows.filter((x) => x.ok)) {
      const found = r.phone ? patients.find((p) => p.phone === r.phone) : null;
      try {
        await createAppointment({ day: r.day, time: r.time, kind: "treatment", patient_id: found?.id ?? null, patient_name: found?.name ?? r.name, phone: r.phone, sms_recipient_verified: false, source: "naver", naver_key: r.key, staff_name: staff });
        ok += 1;
      } catch (e) {
        fails.push(`${r.name}: ${(e as Error).message}`);
      }
    }
    setBusy(false);
    if (fails.length) setError(`${ok}건 넣음. 못 넣은 것: ${fails.join(" / ")}`);
    else onDone();
  }
  return (
    <section className="rounded-lg border border-[#06478f] bg-white p-3 text-sm">
      <p className="text-xs text-stone-600">스마트플레이스 예약 목록을 복사해 붙여 넣으세요. 한 줄에 하나(날짜 · 시간 · 이름 · 연락처 · 예약번호). 종류는 침으로 들어가고, 칸을 눌러 바꿀 수 있습니다. 같은 예약번호는 두 번 안 들어갑니다.</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder={"2026.10.19 오후 2:30 홍길동 010-1234-5678 예약번호 A1B2C3"} className="mt-2 w-full rounded border border-stone-300 px-2 py-1 text-sm" />
      {rows.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {rows.map((r, i) => (
            <li key={i} className={r.ok ? "" : "text-red-700"}>{r.ok ? `${r.day} ${r.time} ${r.name}${r.phone ? ` · ${maskPhone(r.phone)}` : ""}${r.key ? ` · ${r.key}` : ""}` : `못 읽음: ${r.raw}`}</li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" className={PRIMARY} disabled={busy || rows.filter((r) => r.ok).length === 0} onClick={importAll}>N 표시로 넣기 ({rows.filter((r) => r.ok).length}건)</button>
        <button type="button" className={BTN} onClick={onClose}>닫기</button>
      </div>
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </section>
  );
}

export default function AppointmentsPage() {
  return (
    <AuthGate>
      {() => (
        <>
          <AppHeader />
          <Suspense fallback={<p className="p-6 text-stone-500">불러오는 중…</p>}>
            <Board />
          </Suspense>
        </>
      )}
    </AuthGate>
  );
}
