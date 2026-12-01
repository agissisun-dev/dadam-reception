import { normalizePhone } from "./phone";

const APPOINTMENT_PHONE_FORMAT = /^[0-9\s()-]+$/;

/** Appointment-only normalization: never mine digits out of prose or an invalid raw value. */
export function appointmentPhoneForStorage(raw: string | null | undefined): { phone: string | null; automaticEligible: boolean; exclusionReason: string | null } {
  const value = raw?.trim() ?? "";
  if (!value) return { phone: null, automaticEligible: false, exclusionReason: "예약 연락처가 없습니다." };
  if (!APPOINTMENT_PHONE_FORMAT.test(value)) {
    return { phone: value, automaticEligible: false, exclusionReason: "연락처 형식에 숫자·공백·하이픈·괄호 외 문자가 있어" };
  }
  const phone = normalizePhone(value);
  const automaticEligible = /^(010\d{8}|01[16789]\d{7,8})$/.test(phone);
  return { phone, automaticEligible, exclusionReason: automaticEligible ? null : "휴대폰 번호 형식이 아니어서" };
}
