import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), remove: vi.fn(), single: vi.fn() }));
vi.mock("./supabaseClient", () => ({ getSupabase: () => ({ rpc: mocks.rpc, from: mocks.from }) }));
import { saveEntry, type SaveEntryInput } from "./ledger";
const input: SaveEntryInput = {
  day: "2026-12-14", seq: 1, patient_id: null, patient_name: "synthetic",
  insurance_kind: null, cash: 0, cash_receipt: 0, card: 0,
  note_raw: "", memo: "", staff_name: "fixture", items: [], review: false, decoction: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.single.mockResolvedValue({ data: { id: 101, ...input }, error: null });
  mocks.from.mockImplementation(() => {
    const query = { insert: vi.fn(), select: vi.fn(), eq: vi.fn(), single: mocks.single, delete: mocks.remove };
    query.insert.mockReturnValue(query);
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    return query;
  });
});
describe("save RPC completion-unknown protection", () => {
  it.each(["08006", "40003", "PGRST504", "23514", "P0001"])("never deletes or retries on returned %s", async (code) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code, message: "synthetic failure" } });
    await expect(saveEntry(input)).rejects.toThrow("새로고침해 확인해 주세요. 중복 입력하지 마세요.");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith("ledger_entries");
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("preserves the entry after a thrown transport error", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("connection lost"));
    await expect(saveEntry(input)).rejects.toThrow("새로고침해 확인해 주세요. 중복 입력하지 마세요.");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("does not clean up a committed append when the final reload fails", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    mocks.single.mockResolvedValueOnce({ data: { id: 101, ...input }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "reload connection lost" } });
    await expect(saveEntry(input)).rejects.toThrow("새로고침해 확인해 주세요. 중복 입력하지 마세요.");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
