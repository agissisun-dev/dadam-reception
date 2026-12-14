import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrewJob } from "./types";
import { planJobsFromLedger } from "./brewRules";
const mocks = vi.hoisted(() => ({ from: vi.fn(), clinic: vi.fn(), receive: vi.fn() }));
vi.mock("./supabaseClient", () => ({ getSupabase: () => ({ from: mocks.from }) }));
vi.mock("./clinic", () => ({ fetchCurrentClinic: mocks.clinic }));
vi.mock("./patients", () => ({ setPrescriptionReceiveDate: mocks.receive }));
import { listBoardJobs, updateJob } from "./brew";
const base = planJobsFromLedger({ patient_id: null, patient_name: "테스트", title: "발효", fermented: true, day: "2026-12-14", slot: "am", delivery: null, region: null, pouch: null, split: null, staff_name: "", prescription_id: null, ledger_entry_id: null });
const makePair = (): BrewJob[] => base.map((j, i) => ({ ...j, id: i + 1, pair_id: i === 0 ? 2 : 1, clinic: "S", status: "planned", done_at: null, done_by: null, created_at: "", updated_at: "" }));
let rows: BrewJob[];
let writes: { id: number; patch: Partial<BrewJob> }[];
beforeEach(() => {
  vi.clearAllMocks(); rows = makePair(); writes = []; mocks.clinic.mockResolvedValue("S");
  mocks.from.mockImplementation(() => {
    let id = 0; let patch: Partial<BrewJob> | undefined;
    const query = {
      select: vi.fn(() => query), update: vi.fn((p) => { patch = p; return query; }),
      eq: vi.fn((_key, value) => { id = value; return query; }),
      single: vi.fn(async () => {
        if (patch) { writes.push({ id, patch }); return { data: { id }, error: null }; }
        return { data: rows.find((r) => r.id === id), error: null };
      }),
    };
    return query;
  });
});
describe("brew pair update regressions", () => {
  it("legacy move retains exact offset rather than normalizing old end dates", async () => {
    rows[1].day = "2026-12-19"; rows[1].receive_day = "2026-12-19";
    await updateJob(rows[0], { day: "2026-12-15" });
    expect(writes[0]).toMatchObject({ id: 2, patch: { day: "2026-12-20", receive_day: "2026-12-20" } });
    expect(writes[1]).toMatchObject({ id: 1, patch: { day: "2026-12-15" } });
    expect(writes.every((w) => w.patch.fermentation_days === undefined)).toBe(true);
  });
  it("resizes both metadata fields and end receive date, not the start date", async () => {
    await updateJob(rows[0], { fermentation_days: 5 });
    expect(writes[0]).toMatchObject({ id: 2, patch: { day: "2026-12-18", receive_day: "2026-12-18", fermentation_days: 5 } });
    expect(writes[1]).toMatchObject({ id: 1, patch: { day: "2026-12-14", fermentation_days: 5 } });
  });
  it("moves existing five-day pairs together from either endpoint", async () => {
    rows.forEach((r) => { r.fermentation_days = 5; }); rows[1].day = "2026-12-18"; rows[1].receive_day = "2026-12-18";
    await updateJob(rows[1], { day: "2026-12-19" });
    expect(writes[0]).toMatchObject({ id: 1, patch: { day: "2026-12-15" } });
    expect(writes[1]).toMatchObject({ id: 2, patch: { day: "2026-12-19", receive_day: "2026-12-19" } });
  });
  it("rejects another clinic before writing", async () => {
    mocks.clinic.mockResolvedValue("N");
    await expect(updateJob(rows[0], { fermentation_days: 5 })).rejects.toThrow("등록한 병원");
    expect(writes).toEqual([]);
  });
});
describe("board pair hydration", () => {
  it("bounds context to +/-7 days then hydrates missing partners", async () => {
    const calls: unknown[][] = [];
    mocks.from.mockImplementation(() => {
      let mode = "dated";
      const query = {
        select: () => query, gte: (...args: unknown[]) => { calls.push(["gte", ...args]); return query; },
        lte: (...args: unknown[]) => { calls.push(["lte", ...args]); return query; },
        order: () => query,
        in: (key: string, value: unknown) => { calls.push(["in", key, value]); mode = key; return query; },
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: mode === "dated" ? [] : mode === "kind" ? [rows[0]] : [rows[1]], error: null }).then(resolve),
      };
      return query;
    });
    const result = await listBoardJobs("2026-12-14", "2026-12-26");
    expect(result.map((j) => j.id)).toEqual([1, 2]);
    expect(calls).toContainEqual(["gte", "day", "2026-12-07"]);
    expect(calls).toContainEqual(["lte", "day", "2027-01-02"]);
    expect(calls).toContainEqual(["in", "id", [2]]);
  });
});
