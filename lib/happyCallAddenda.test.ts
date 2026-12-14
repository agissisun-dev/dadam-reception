import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HappyCallRow } from "./types";
import { isCompletionAction, matchesCompletedHappyCall, validateHappyCallAddendum } from "./happyCallRules";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("./supabaseClient", () => ({ getSupabase: () => mocks }));
import { addHappyCallAddendum } from "./happyCalls";
beforeEach(() => { mocks.rpc.mockReset(); mocks.from.mockReset(); });
describe("completed happy-call addenda", () => {
  it("appends through the isolated RPC without table updates, reopening or SMS", async () => {
    mocks.rpc.mockResolvedValue({ error: null });
    await addHappyCallAddendum(71, " 늦게 온 답변 ", " 담당자 ");
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("add_happy_call_addendum", { p_happy_call_id: 71, p_memo: "늦게 온 답변", p_staff_name: "담당자" });
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("rejects blank/oversized contents and missing staff before any write", async () => {
    for (const [memo,staff] of [["  ","직원"],["내용"," "],["a".repeat(10001),"직원"]]) await expect(addHappyCallAddendum(1,memo,staff)).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(validateHappyCallAddendum(" 답변 "," 직원 ")).toEqual({memo:"답변",staff:"직원"});
  });
  it("surfaces RLS/RPC failure without falling back to destructive writes", async () => {
    mocks.rpc.mockResolvedValue({ error: { message: "denied" } });
    await expect(addHappyCallAddendum(71,"답변","직원")).rejects.toThrow("denied");
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("extra records never become the original completion", () => {
    expect(isCompletionAction("contacted")).toBe(true);
    expect(isCompletionAction("represcribed")).toBe(true);
    expect(isCompletionAction("excluded")).toBe(true);
    for (const action of ["addendum","rescheduled","missed"]) expect(isCompletionAction(action)).toBe(false);
  });
  it("finds completed rows by patient, normalized phone, original memo and late reply; ignores pending", () => {
    const row = { status:"contacted", note:"1차", due_date:"2026-01-01", prescription:{receive_date:"2025-12-25",patient:{name:"가상환자",phone:"010-0000-1234",family_phone:null,memo:null}},last:{memo:"원래 통화",staff_name:"직원A",created_at:"2026-01-01"},addenda:[{memo:"늦은 답변",staff_name:"직원B",created_at:"2026-02-01"}] } as unknown as HappyCallRow & {last:{memo:string;staff_name:string;created_at:string};addenda:{memo:string;staff_name:string;created_at:string}[]};
    const snapshot = JSON.stringify(row);
    for (const q of ["가상환자","01000001234","원래 통화","늦은 답변","직원B","2026-02-01",""]) expect(matchesCompletedHappyCall(row,q)).toBe(true);
    expect(matchesCompletedHappyCall(row,"없는 내용")).toBe(false);
    expect(matchesCompletedHappyCall({...row,status:"pending"},"가상환자")).toBe(false);
    expect(JSON.stringify(row)).toBe(snapshot);
  });
});

import { listCompletedHappyCalls } from "./happyCalls";
it("paginates old completed calls and notes without replacing completion metadata", async () => {
  const calls = Array.from({ length: 201 }, (_, i) => ({ id: i + 1, status: "contacted", due_date: "2026-01-01" }));
  const original = { id: 1, happy_call_id: 201, action: "contacted", memo: "원래 내용", staff_name: "원래 직원", created_at: "2026-01-01T00:00:00Z" };
  const notes = Array.from({ length: 201 }, (_, i) => ({ id: i + 1, happy_call_id: 201, memo: "추가 " + i, staff_name: "다른 직원", created_at: "2026-02-01T00:00:00Z" }));
  const pages: Record<string, unknown[][]> = { happy_calls: [calls.slice(0,200), calls.slice(200)], happy_call_addenda: [notes.slice(0,200), notes.slice(200)], contact_logs: [[], [original]] };
  const ranges: Record<string, unknown[]> = {};
  mocks.from.mockImplementation((table: string) => {
    const query: Record<string, unknown> = {};
    for (const method of ["select","neq","eq","order","in"]) query[method] = () => query;
    query.range = (from: number,to: number) => { (ranges[table] ??= []).push([from,to]); return query; };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: pages[table].shift() ?? [], error: null }).then(resolve);
    return query;
  });
  const result = await listCompletedHappyCalls();
  expect(result).toHaveLength(201);
  expect(result[200].last).toEqual(original);
  expect(result[200].addenda).toHaveLength(201);
  expect(ranges.happy_calls).toEqual([[0,199],[200,399]]);
  expect(ranges.happy_call_addenda).toEqual([[0,199],[200,399]]);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
