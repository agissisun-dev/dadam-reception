import { describe, expect, it } from "vitest";
import { appointmentPhoneForStorage } from "./appointmentPhone";
import { selectedBookingPatient } from "./appointmentBooking";

describe("appointment phone storage", () => {
  it("does not extract a mobile number from invalid raw text", () => {
    expect(appointmentPhoneForStorage("bad 010-1234-5678")).toEqual({ phone: "bad 010-1234-5678", automaticEligible: false, exclusionReason: "연락처 형식에 숫자·공백·하이픈·괄호 외 문자가 있어" });
  });
  it("normalizes a permitted formatted mobile", () => {
    expect(appointmentPhoneForStorage("(010) 1234-5678")).toMatchObject({ phone: "01012345678", automaticEligible: true, exclusionReason: null });
  });
  it("matches the worker's exact 010 length", () => {
    expect(appointmentPhoneForStorage("010-123-4567").automaticEligible).toBe(false);
    expect(appointmentPhoneForStorage("010-1234-5678").automaticEligible).toBe(true);
  });
});

describe("booking patient linkage", () => {
  const patients = [{ id: 1, name: "홍길동", phone: "01011112222" }];
  it("never infers a unique same-name patient", () => {
    expect(selectedBookingPatient(patients, null)).toBeNull();
  });
  it("keeps an explicit ID-bound preset", () => {
    expect(selectedBookingPatient(patients, 1)).toEqual(patients[0]);
  });
});
