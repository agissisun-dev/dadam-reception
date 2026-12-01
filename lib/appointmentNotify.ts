import { getAppointmentAutomationStatus, type AppointmentAutomationStatus } from "./appointmentAutomation";
import type { Appointment } from "./types";
/** A booking INSERT atomically creates eligible durable intents. This only reads authoritative state; it never sends, claims, or marks sent. */
export async function autoNotify(a: Appointment): Promise<{ appointment: Appointment; status: AppointmentAutomationStatus }> { const status = await getAppointmentAutomationStatus(a.id, a.clinic); return { appointment: a, status }; }
