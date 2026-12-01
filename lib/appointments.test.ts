import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppointment, getSettings, saveSettings } from "./appointments";
import { defaultNotifyBody, LEGACY_NOTIFY_BODY } from "./appointmentRules";

const mocks = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  clinic: "N" as "S" | "N",
  upsert: vi.fn(async () => ({ error: null })),
  insert: vi.fn(() => ({ select: () => ({ single: async () => ({ data: { id: 9 }, error: null }) }) })),
}));
vi.mock("./clinic", () => ({ fetchCurrentClinic: async () => mocks.clinic }));
vi.mock("./supabaseClient", () => ({ getSupabase: () => ({ from: () => ({
  select: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }),
  upsert: mocks.upsert,
  insert: mocks.insert,
}) }) }));

beforeEach(() => { mocks.row = null; mocks.clinic = "N"; mocks.upsert.mockClear(); mocks.insert.mockClear(); });

describe("예약 설정의 병원별 기본 문구", () => {
  it("행이 없으면 로그인 병원 N과 꺼진 자동 문자를 반환", async () => {
    expect(await getSettings()).toMatchObject({ clinic: "N", notify_body: defaultNotifyBody("N"), auto_notify: false, remind_enabled: false });
  });
  it("예전 DB 기본 문구만 갱신하고 사용자 문구는 보존", async () => {
    mocks.row = { clinic: "S", notify_body: LEGACY_NOTIFY_BODY, auto_notify: true };
    expect(await getSettings()).toMatchObject({ clinic: "S", notify_body: defaultNotifyBody("S"), auto_notify: true });
    mocks.row = { clinic: "N", notify_body: "직접 쓴 {이름}님 {날짜} {시간} 문구" };
    expect((await getSettings()).notify_body).toBe("직접 쓴 {이름}님 {날짜} {시간} 문구");
    // 날짜·시간 자리표가 없는 글은 예약 문구로 못 쓰므로 기본 문구로 (다담에스 문구에 날짜·시간이 안 들어가던 문제)
    mocks.row = { clinic: "S", notify_body: "직접 쓴 {이름}님 문구" };
    expect((await getSettings()).notify_body).toBe(defaultNotifyBody("S"));
  });
  it("문구만 저장할 때 샘플이 아닌 자리표와 기존 자동문자 상태 저장", async () => {
    mocks.row = { clinic: "N", notify_body: LEGACY_NOTIFY_BODY, auto_notify: false, remind_enabled: false };
    await saveSettings({ notify_body: defaultNotifyBody("N") });
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ clinic: "N", notify_body: defaultNotifyBody("N"), auto_notify: false, remind_enabled: false }));
  });
});


describe("appointment creation preserves raw phone safety for each clinic", () => {
  const base = { day: "2026-12-02", time: "10:00", kind: "consult" as const, patient_id: null, patient_name: "예약자", source: "desk" as const, staff_name: "test" };
  it.each(["S", "N"] as const)("does not mine digits from invalid input in clinic %s", async (clinic) => {
    mocks.clinic = clinic;
    await createAppointment({ ...base, phone: "bad 010-1234-5678" });
    expect(mocks.insert).toHaveBeenLastCalledWith(expect.objectContaining({ phone: "bad 010-1234-5678", sms_recipient_verified: false }));
  });
  it("stores a permitted formatted mobile as the valid number only after explicit recipient confirmation", async () => {
    await createAppointment({ ...base, phone: "010-1234-5678", sms_recipient_verified: true });
    expect(mocks.insert).toHaveBeenLastCalledWith(expect.objectContaining({ phone: "01012345678", sms_recipient_verified: true }));
  });
  it("defaults omitted recipient verification to false", async () => {
    await createAppointment({ ...base, phone: "010-1234-5678" });
    expect(mocks.insert).toHaveBeenLastCalledWith(expect.objectContaining({ phone: "01012345678", sms_recipient_verified: false }));
  });
});
