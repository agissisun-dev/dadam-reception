import { describe, expect, it } from "vitest";
import { AppointmentAutomationUnavailable, automationBookingMessage, parseAppointmentAutomationStatus } from "./appointmentAutomation";

const ready = (confirmation: unknown, clinic: "S" | "N" = "S") => ({ clinic, configured: true, auto_enabled: false, activated_at: null, device_online: true, sender_verified: true, notice: null, confirmation, reminder: null });

describe("appointment automation status", () => {
  it("keeps queued confirmation distinct from sent", () => {
    const status = parseAppointmentAutomationStatus(ready({ state: "pending", job_id: 9, message_id: null, error_code: null, warning: null }));
    expect(automationBookingMessage(status)).toEqual({ queued: true, error: null, detail: "예약이 저장되었습니다. SMS가 대기열에 들어갔습니다. 아직 발송 완료가 아닙니다." });
  });
  it("locks unknown outcomes instead of offering an automatic retry", () => {
    const status = parseAppointmentAutomationStatus(ready({ state: "unknown", job_id: 9, message_id: null, error_code: null, warning: null }));
    expect(automationBookingMessage(status).error).toContain("자동 재시도하지 않습니다");
    expect(automationBookingMessage(status).queued).toBe(false);
  });
  it("rejects a cross-clinic status payload", () => {
    expect(() => parseAppointmentAutomationStatus(ready(null, "N"), "S")).toThrow(AppointmentAutomationUnavailable);
  });
});
