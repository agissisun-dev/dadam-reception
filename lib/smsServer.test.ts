import { describe, expect, it, vi } from "vitest";
import { appointmentAutomationSendDecision, appointmentManualOriginDecision, parseManualConfirmed, smsConfig, solapiSend, writeSmsLog, resolveRecipient } from "./smsServer";

const shared = { SOLAPI_API_KEY: "fake-key", SOLAPI_API_SECRET: "fake-secret", SMS_SENDER_NUMBER: "01000000000" };
describe("clinic sender isolation", () => {
  it("never defaults a clinic or accepts the old shared sender", () => {
    expect(smsConfig(undefined, shared)).toBeNull();
    expect(smsConfig("S", shared)).toBeNull();
    expect(smsConfig("N", { ...shared, SMS_SENDER_NUMBER_S: "0212345678" })).toBeNull();
  });
  it("shared keys require an explicit sender for the current clinic", () => {
    expect(smsConfig("S", { ...shared, SMS_SENDER_NUMBER_S: "02-1234-5678" })?.from).toBe("0212345678");
    expect(smsConfig("N", { ...shared, SMS_SENDER_NUMBER_N: "01011112222" })?.from).toBe("01011112222");
  });
  it("does not mix partial clinic-specific key pairs with shared credentials", () => {
    expect(smsConfig("N", { ...shared, SMS_SENDER_NUMBER_N: "0212345678", SOLAPI_API_KEY_N: "own" })).toBeNull();
    expect(smsConfig("N", { ...shared, SMS_SENDER_NUMBER_N: "0212345678", SOLAPI_API_KEY_N: "own", SOLAPI_API_SECRET_N: "pair" })?.apiKey).toBe("own");
  });
  it("rejects malformed sender configuration", () => {
    expect(smsConfig("S", { ...shared, SMS_SENDER_NUMBER_S: "123" })).toBeNull();
  });
});
describe("provider acceptance and audit failures (mocked, never live)", () => {
  it("returns uncertain outcome on network failure without retrying", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const r = await solapiSend({ apiKey: "fake", apiSecret: "fake", from: "0212345678" }, { to: "01011112222", text: "a", type: "SMS" });
      expect(r).toMatchObject({ ok: false, unknown: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it("reports a returned Supabase audit error, not just thrown errors", async () => {
    const sb = { from: () => ({ insert: async () => ({ error: { message: "offline" } }) }) };
    expect(await writeSmsLog(sb as never, {} as never)).toBe(false);
  });
});

function recipientFixture(rows: Record<string, unknown>) {
 return { from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) }) }) }) } as never;
}
describe("fresh recipient opt-out checks", () => {
 const patient = { id: 7, name: "가상환자", phone: "01011112222", family_phone: null, family_note: null, excluded_at: "2026-11-12T00:00:00Z" };
 it("blocks an excluded registered patient", async () => { expect((await resolveRecipient(recipientFixture({patients:patient}), {to:patient.phone,patientId:7,appointmentId:0})).ok).toBe(false); });
 it("blocks excluded patients even when the appointment phone matches", async () => { const a={id:1,patient_id:7,patient_name:patient.name,phone:patient.phone}; expect((await resolveRecipient(recipientFixture({patients:patient,appointments:a}), {to:patient.phone,patientId:7,appointmentId:1})).ok).toBe(false); });
 it("fails closed when a linked patient is hidden or missing", async () => { const a={id:1,patient_id:7,patient_name:patient.name,phone:patient.phone}; expect((await resolveRecipient(recipientFixture({appointments:a}), {to:patient.phone,patientId:7,appointmentId:1})).ok).toBe(false); });
 it("allows an unlinked reservation saved phone", async () => { const a={id:1,patient_id:null,patient_name:"가상예약",phone:patient.phone}; expect((await resolveRecipient(recipientFixture({appointments:a}), {to:patient.phone,patientId:0,appointmentId:1})).ok).toBe(true); });
});

describe("strict provider acceptance evidence (all fetches mocked)", () => {
  const cfg = { apiKey: "fake", apiSecret: "fake", from: "0212345678" };
  const msg = { to: "01011112222", text: "test", type: "SMS" as const };
  it.each([
    { label: "success code without ID", payload: { statusCode: "2000" } },
    { label: "malformed code with ID", payload: { statusCode: "2garbage", messageId: "fake-id" } },
    { label: "missing code with ID", payload: { messageId: "fake-id" } },
    { label: "blank ID", payload: { statusCode: "2000", messageId: "  " } },
  ])("treats $label as unknown, not accepted", async ({ payload }) => {
    const mocked = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal("fetch", mocked);
    try { expect(await solapiSend(cfg, msg)).toMatchObject({ ok: false, unknown: true }); expect(mocked).toHaveBeenCalledTimes(1); }
    finally { vi.unstubAllGlobals(); }
  });
  it("does not accept an unreadable 2xx response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json", { status: 200 })));
    try { expect(await solapiSend(cfg, msg)).toMatchObject({ ok: false, unknown: true }); } finally { vi.unstubAllGlobals(); }
  });
  it("does not retry or claim rejection on HTTP 5xx", async () => {
    const mocked = vi.fn().mockResolvedValue(new Response(JSON.stringify({ errorMessage: "offline" }), { status: 500 }));
    vi.stubGlobal("fetch", mocked);
    try { expect(await solapiSend(cfg, msg)).toMatchObject({ ok: false, unknown: true }); expect(mocked).toHaveBeenCalledTimes(1); } finally { vi.unstubAllGlobals(); }
  });
  it("accepts an explicit success code and non-empty ID", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ statusCode: "2000", messageId: "fake-id" }), { status: 200 })));
    try { expect(await solapiSend(cfg, msg)).toEqual({ ok: true, messageId: "fake-id" }); } finally { vi.unstubAllGlobals(); }
  });
  it("preserves a well-formed provider refusal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ statusCode: "3010", errorMessage: "fake refusal" }), { status: 200 })));
    try { const result = await solapiSend(cfg, msg); expect(result.ok).toBe(false); expect("unknown" in result).toBe(false); } finally { vi.unstubAllGlobals(); }
  });
});


describe("appointment automatic intent duplicate guard", () => {
  const status = (state: "pending" | "claimed" | "sending" | "accepted" | "unknown" | null) => ({ confirmation: state ? { state, job_id: 1, message_id: null, error_code: null, warning: null } : null });
  it("blocks a stale automatic request after accepted", () => {
    expect(appointmentAutomationSendDecision(status("accepted"), false)).toMatchObject({ allowed: false });
  });
  it("allows a current explicitly manual request after accepted", () => {
    expect(appointmentAutomationSendDecision(status("accepted"), true)).toEqual({ allowed: true });
  });
  it.each(["pending", "claimed", "sending", "unknown"] as const)("always blocks %s, including explicit manual", (state) => {
    expect(appointmentAutomationSendDecision(status(state), false)).toMatchObject({ allowed: false });
    expect(appointmentAutomationSendDecision(status(state), true)).toMatchObject({ allowed: false });
  });
  it("keeps an existing appointment with no automatic intent manually sendable", () => {
    expect(appointmentAutomationSendDecision(status(null), false)).toEqual({ allowed: true });
  });
  it("treats absent marker as legacy and requires a strict boolean when supplied", () => {
    expect(parseManualConfirmed(undefined)).toEqual({ ok: true, manualConfirmed: false });
    expect(parseManualConfirmed(true)).toEqual({ ok: true, manualConfirmed: true });
    expect(parseManualConfirmed("true")).toEqual({ ok: false });
  });
});


describe("cached appointment SMS origin compatibility", () => {
  it("rejects every unmarked appointment-backed legacy request, including no intent", () => {
    expect(appointmentManualOriginDecision(44, false)).toMatchObject({ allowed: false });
  });
  it("keeps current marked manual sends eligible for the intent guard", () => {
    expect(appointmentManualOriginDecision(44, true)).toEqual({ allowed: true });
    expect(appointmentManualOriginDecision(0, false)).toEqual({ allowed: true });
  });
});
