import { getSupabase } from "./supabaseClient";
import type { ClinicCode } from "./clinic";

export const AUTOMATION_INTENT_STATES = ["pending", "claimed", "sending", "accepted", "failed", "unknown", "expired", "suppressed", "not_requested"] as const;
export type AutomationIntentState = (typeof AUTOMATION_INTENT_STATES)[number];
export type AppointmentAutomationIntent = { state: AutomationIntentState; job_id: string | number | null; message_id: string | null; error_code: string | null; warning: string | null };
export type AppointmentAutomationStatus = { clinic: ClinicCode; configured: boolean; auto_enabled: boolean; activated_at: string | null; device_online: boolean; sender_verified: boolean; notice: string | null; confirmation: AppointmentAutomationIntent | null; reminder: AppointmentAutomationIntent | null };

export class AppointmentAutomationUnavailable extends Error { constructor(message = "자동 문자 상태를 확인할 수 없습니다. 안전을 위해 자동 발송을 시도하지 않았습니다.") { super(message); this.name = "AppointmentAutomationUnavailable"; } }
function isObject(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function intentFrom(value: unknown): AppointmentAutomationIntent | null { if (value === null) return null; if (!isObject(value) || typeof value.state !== "string" || !AUTOMATION_INTENT_STATES.includes(value.state as AutomationIntentState)) throw new AppointmentAutomationUnavailable(); return { state: value.state as AutomationIntentState, job_id: typeof value.job_id === "string" || typeof value.job_id === "number" ? value.job_id : null, message_id: typeof value.message_id === "string" ? value.message_id : null, error_code: typeof value.error_code === "string" ? value.error_code : null, warning: typeof value.warning === "string" ? value.warning : null }; }
/** Validates the read-only staff RPC payload before it reaches booking UI. */
export function parseAppointmentAutomationStatus(value: unknown, expectedClinic?: ClinicCode): AppointmentAutomationStatus {
  if (!isObject(value) || (value.clinic !== "S" && value.clinic !== "N") || (expectedClinic && value.clinic !== expectedClinic)) throw new AppointmentAutomationUnavailable();
  const configured = value.configured;
  const autoEnabled = value.auto_enabled;
  const deviceOnline = value.device_online;
  const senderVerified = value.sender_verified;
  if (typeof configured !== "boolean" || typeof autoEnabled !== "boolean" || typeof deviceOnline !== "boolean" || typeof senderVerified !== "boolean") throw new AppointmentAutomationUnavailable();
  if (value.activated_at !== null && typeof value.activated_at !== "string") throw new AppointmentAutomationUnavailable();
  if (value.notice !== null && typeof value.notice !== "string") throw new AppointmentAutomationUnavailable();
  return { clinic: value.clinic, configured, auto_enabled: autoEnabled, activated_at: value.activated_at, device_online: deviceOnline, sender_verified: senderVerified, notice: value.notice, confirmation: intentFrom(value.confirmation), reminder: intentFrom(value.reminder) };
}
/** Reads authoritative database/relay state. This RPC never creates, claims, or sends an intent. */
export async function getAppointmentAutomationStatus(appointmentId?: number, expectedClinic?: ClinicCode): Promise<AppointmentAutomationStatus> { const { data, error } = await getSupabase().rpc("sms_appointment_auto_status", { p_appointment_id: appointmentId ?? null }); if (error) throw new AppointmentAutomationUnavailable(); return parseAppointmentAutomationStatus(data, expectedClinic); }
export function automationBookingMessage(status: AppointmentAutomationStatus): { queued: boolean; error: string | null; detail: string } { const intent = status.confirmation; if (!intent || intent.state === "not_requested") return { queued: false, error: null, detail: "예약이 저장되었습니다. 자동 문자 대상이 아닙니다." }; if (["pending", "claimed", "sending"].includes(intent.state)) return { queued: true, error: null, detail: "예약이 저장되었습니다. SMS가 대기열에 들어갔습니다. 아직 발송 완료가 아닙니다." }; if (intent.state === "accepted") return { queued: false, error: null, detail: "예약이 저장되었습니다. SMS 발송 요청이 접수되었습니다." }; if (intent.state === "unknown") return { queued: false, error: "발송 결과를 확인하지 못했습니다. 자동 재시도하지 않습니다.", detail: "예약은 저장되었습니다." }; return { queued: false, error: intent.warning || intent.error_code || "자동 SMS를 대기열에 넣지 못했습니다.", detail: "예약은 저장되었습니다." }; }
