/** A typed name is only a suggestion. A patient is linked only by an explicit ID selection or an ID-bound preset. */
export function selectedBookingPatient<T extends { id: number }>(patients: T[], patientId: number | null): T | null {
  return patientId === null ? null : patients.find((patient) => patient.id === patientId) ?? null;
}
