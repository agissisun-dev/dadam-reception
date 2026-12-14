import { describe, it, expect } from "vitest";
import { dayCounts, defaultReceiveDay, fermentEndDay, fermentMidDays, jobLabel, layoutWeek, planJobsFromLedger, weekDays, weekMonday, brewTitle, resizeFermentPair } from "./brewRules";
import type { BrewJob } from "./types";

describe("주 계산", () => {
  it("월요일 찾기: 금요일 10/2 → 9/28, 일요일 10/4 → 10/5(다음 주)", () => {
    expect(weekMonday("2026-10-02")).toBe("2026-09-28");
    expect(weekMonday("2026-10-04")).toBe("2026-10-05");
    expect(weekMonday("2026-10-05")).toBe("2026-10-05");
  });
  it("월~토 여섯 날", () => {
    expect(weekDays("2026-10-05")).toEqual(["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10"]);
  });
});

describe("발효·받는 날", () => {
  it("발효는 사흘: 목 10/8 → 토 10/10", () => expect(fermentEndDay("2026-10-08")).toBe("2026-10-10"));
  it("셋째 날이 일요일이면 월요일: 금 10/9 → 월 10/12", () => expect(fermentEndDay("2026-10-09")).toBe("2026-10-12"));
  it("받는 날 기본 = 달이는 날, 발효는 발효끝", () => {
    expect(defaultReceiveDay("2026-10-06", false)).toBe("2026-10-06");
    expect(defaultReceiveDay("2026-10-08", true)).toBe("2026-10-10");
  });
});

describe("칸 글", () => {
  const j = (p: Partial<BrewJob>): Parameters<typeof jobLabel>[0] => ({
    patient_name: "김하나", title: "보험(처방)", kind: "decoction", delivery: "pickup", region: null, split_no: null, split_of: null, status: "planned", ...p,
  });
  it("이름-종류-직 (옛 제목 보험(처방)·탕약일반은 보험·일반으로 줄여 보임)", () => {
    expect(jobLabel(j({}))).toBe("김하나-보험-직");
    expect(jobLabel(j({ title: "탕약일반" }))).toBe("김하나-일반-직");
    expect(jobLabel(j({ title: "탕약발효" }))).toBe("김하나-발효-직");
    expect(jobLabel(j({ patient_name: "", title: "지정처방", kind: "batch", delivery: null }))).toBe("지정");
    expect(brewTitle("insurance")).toBe("보험");
    expect(brewTitle("fermented")).toBe("발효");
    expect(brewTitle(null)).toBe("일반");
  });
  it("택배 지역·분할·끝남", () => {
    expect(jobLabel(j({ delivery: "courier", region: "안양", split_no: 1, split_of: 2, status: "done" }))).toBe("김하나-보험-#1/2-택(안양) o");
  });
  it("발효 짝은 종류 대신 발효시작/끝. 직/택은 발효끝(나가는 날)에만", () => {
    expect(jobLabel(j({ kind: "ferment_start", title: "발효 48만원", delivery: "pickup" }))).toBe("김하나-발효시작");
    expect(jobLabel(j({ kind: "ferment_end", title: "발효 48만원", delivery: "courier", region: "수원" }))).toBe("김하나-발효끝-택(수원)");
  });
  it("묶음·메모는 이름 없이", () => expect(jobLabel(j({ patient_name: "", title: "디스크 100팩", kind: "batch", delivery: null }))).toBe("디스크 100팩"));
});

describe("planJobsFromLedger", () => {
  const base = { patient_id: 1, patient_name: "김하나", day: "2026-10-08", slot: "am" as const, delivery: "courier" as const, region: "수원", pouch: "다담", staff_name: "박정희샘", prescription_id: 9, ledger_entry_id: 5 };
  it("보통 탕약은 칸 하나, 받는 날 = 달이는 날", () => {
    const r = planJobsFromLedger({ ...base, title: "보험(처방)", fermented: false, split: null });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "decoction", day: "2026-10-08", receive_day: "2026-10-08", pouch: "다담" });
  });
  it("발효는 시작·끝 짝, 끝은 +2일, 받는 날은 끝 날", () => {
    const r = planJobsFromLedger({ ...base, title: "발효 48만원", fermented: true, split: null });
    expect(r.map((x) => [x.kind, x.day])).toEqual([["ferment_start", "2026-10-08"], ["ferment_end", "2026-10-10"]]);
    expect(r[1].pairWithPrev).toBe(true);
    expect(r[1].receive_day).toBe("2026-10-10");
  });
  it("2회 분할이면 2회분은 날짜 미정", () => {
    const r = planJobsFromLedger({ ...base, title: "일반 42만원", fermented: false, split: 2 });
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ split_no: 1, split_of: 2, day: "2026-10-08" });
    expect(r[1]).toMatchObject({ split_no: 2, split_of: 2, day: null });
  });
});

describe("fermentMidDays", () => {
  it("목 발효시작 · 토 발효끝이면 금요일에 발효중", () => {
    const base = { slot: "am" as const, patient_id: null, title: "발효", delivery: null, region: null, pouch: null, split_no: null, split_of: null, memo: null, max_jobs: null, status: "planned" as const, done_at: null, done_by: null, receive_day: null, prescription_id: null, ledger_entry_id: null, sort_order: 0, staff_name: "", created_at: "", updated_at: "" };
    const jobs: BrewJob[] = [
      { ...base, id: 1, day: "2026-10-08", kind: "ferment_start", patient_name: "김하나", pair_id: 2 },
      { ...base, id: 2, day: "2026-10-10", kind: "ferment_end", patient_name: "김하나", pair_id: 1 },
    ];
    expect(fermentMidDays(jobs)).toEqual([{ day: "2026-10-09", jobId: 1, label: "김하나", clinic: "S" }]);
  });
});

describe("layoutWeek — 발효시작·발효중·발효끝은 같은 줄", () => {
  const base = { slot: "am" as const, patient_id: null, title: "탕약일반", delivery: null, region: null, pouch: null, split_no: null, split_of: null, memo: null, max_jobs: null, status: "planned" as const, done_at: null, done_by: null, receive_day: null, prescription_id: null, ledger_entry_id: null, sort_order: 0, staff_name: "", created_at: "", updated_at: "", pair_id: null };
  const days = weekDays("2026-10-05");
  it("화 발효시작 → 수 발효중 → 목 발효끝이 한 줄, 수요일 다른 탕약은 다음 줄", () => {
    const jobs: BrewJob[] = [
      { ...base, id: 1, day: "2026-10-06", kind: "ferment_start", patient_name: "이명자", pair_id: 2 },
      { ...base, id: 2, day: "2026-10-08", kind: "ferment_end", patient_name: "이명자", pair_id: 1 },
      { ...base, id: 3, day: "2026-10-07", kind: "decoction", patient_name: "박소영" },
      { ...base, id: 4, day: "2026-10-06", kind: "ferment_start", patient_name: "이혜정", pair_id: 5 },
      { ...base, id: 5, day: "2026-10-08", kind: "ferment_end", patient_name: "이혜정", pair_id: 4 },
    ];
    const { am, pm } = layoutWeek(days, jobs);
    expect(pm).toEqual([]);
    expect(am).toHaveLength(3);
    const names = (r: (typeof am)[number]) => r.map((c) => (c === null ? "" : c.type === "mid" ? `${c.label}중` : `${c.job.patient_name}${c.job.kind === "ferment_start" ? "시작" : c.job.kind === "ferment_end" ? "끝" : ""}`));
    expect(names(am[0])).toEqual(["", "이명자시작", "이명자중", "이명자끝", "", ""]);
    expect(names(am[1])).toEqual(["", "이혜정시작", "이혜정중", "이혜정끝", "", ""]);
    expect(names(am[2])).toEqual(["", "", "박소영", "", "", ""]);
  });
  it("오후 시작 발효는 오후 줄에 짝째로, 지난주에 시작한 발효끝은 이 주의 발효중과 함께", () => {
    const jobs: BrewJob[] = [
      { ...base, id: 1, day: "2026-10-08", slot: "pm", kind: "ferment_start", patient_name: "김하나", pair_id: 2 },
      { ...base, id: 2, day: "2026-10-10", kind: "ferment_end", patient_name: "김하나", pair_id: 1 },
      { ...base, id: 3, day: "2026-10-03", kind: "ferment_start", patient_name: "최둘", pair_id: 4 }, // 지난주 토요일 시작 → 월 10/5 끝
      { ...base, id: 4, day: "2026-10-05", kind: "ferment_end", patient_name: "최둘", pair_id: 3 },
    ];
    const { am, pm } = layoutWeek(days, jobs);
    expect(pm).toHaveLength(1);
    expect(pm[0].map((c) => c && c.type)).toEqual([null, null, null, "job", "mid", "job"]);
    expect(am).toHaveLength(1);
    expect(am[0][0]).toMatchObject({ type: "job", job: { id: 4 } });
  });
});

describe("dayCounts", () => {
  const mk = (kind: BrewJob["kind"], extra: Partial<BrewJob> = {}): BrewJob => ({
    id: 0, day: "2026-10-08", slot: "am", kind, patient_id: null, patient_name: "", title: "", delivery: null, region: null, pouch: null,
    split_no: null, split_of: null, memo: null, max_jobs: null, status: "planned", done_at: null, done_by: null, receive_day: null,
    prescription_id: null, ledger_entry_id: null, pair_id: null, sort_order: 0, staff_name: "", created_at: "", updated_at: "", ...extra,
  });
  it("달이기는 탕약+발효시작, 짜기는 발효끝, 묶음 따로, 한도는 요일 기준", () => {
    const r = dayCounts([mk("decoction"), mk("ferment_start"), mk("ferment_end"), mk("batch")], { weekday: 4, note: "", max_jobs: 4 });
    expect(r).toEqual({ brew: 2, press: 1, batch: 1, max: 4 });
  });
  it("메모에 한도가 있으면 그날은 그 한도(월차 → 0)", () => {
    expect(dayCounts([mk("note", { max_jobs: 0 })], { weekday: 4, note: "", max_jobs: 4 }).max).toBe(0);
  });
});

describe("발효환 5일 regression", () => {
  const base = { patient_id: null, patient_name: "테스트", day: "2026-12-14", slot: "am" as const, delivery: "courier" as const, region: null, pouch: null, staff_name: "", prescription_id: null, ledger_entry_id: null, title: "발효환", fermented: true, split: null };
  const persisted = (day: string, kind: BrewJob["kind"], id: number): BrewJob => ({ ...planJobsFromLedger(base)[0], day, kind, id, pair_id: id === 1 ? 2 : 1, status: "planned", done_at: null, done_by: null, created_at: "", updated_at: "" });
  it("inclusive five-day +4, Sunday endpoint rolls to Monday only", () => {
    expect(fermentEndDay("2026-12-14", 5)).toBe("2026-12-18");
    expect(fermentEndDay("2026-12-16", 5)).toBe("2026-12-21");
    expect(fermentEndDay("2026-12-17", 5)).toBe("2026-12-21");
    expect(fermentEndDay("2026-12-18", 5)).toBe("2026-12-22");
    expect(fermentEndDay("2026-12-18")).toBe("2026-12-21");
  });
  it("stores duration on both five-day endpoints and unscheduled splits, old ledger stays 3 days", () => {
    const rows = planJobsFromLedger({ ...base, fermentation_days: 5, split: 2 });
    expect(rows.map((r) => r.fermentation_days)).toEqual([5, 5, 5]);
    expect(rows[1]).toMatchObject({ day: "2026-12-18", receive_day: "2026-12-18", pairWithPrev: true });
    expect(rows[2].day).toBeNull();
    expect(planJobsFromLedger(base)[1].day).toBe("2026-12-16");
  });
  it("explicit 3→5 resize works from either endpoint and with a pair move", () => {
    const start = persisted("2026-12-14", "ferment_start", 1);
    const end = persisted("2026-12-16", "ferment_end", 2);
    const before = JSON.stringify([start, end]);
    expect(resizeFermentPair(start, end, 5)).toEqual({ jobDay: "2026-12-14", pairDay: "2026-12-18" });
    expect(resizeFermentPair(end, start, 5)).toEqual({ jobDay: "2026-12-18", pairDay: "2026-12-14" });
    expect(resizeFermentPair(start, end, 5, "2026-12-16")).toEqual({ jobDay: "2026-12-16", pairDay: "2026-12-21" });
    expect(resizeFermentPair(start, end, 3)).toEqual({ jobDay: "2026-12-14", pairDay: "2026-12-16" });
    expect(JSON.stringify([start, end])).toBe(before);
    expect(() => resizeFermentPair(start, null, 5)).toThrow();
  });
  it("missing five-day end still has three intermediate days; actual historical end takes priority", () => {
    const start = { ...persisted("2026-12-14", "ferment_start", 1), fermentation_days: 5 as const };
    expect(fermentMidDays([start]).map((m) => m.day)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    const end = persisted("2026-12-16", "ferment_end", 2);
    expect(fermentMidDays([start, end]).map((m) => m.day)).toEqual(["2026-12-15"]);
    expect(jobLabel(start)).toContain("발효환시작");
  });
});
