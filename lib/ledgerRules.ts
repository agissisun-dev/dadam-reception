import type { CabinetItem, DecoctionKind, LedgerCode, LedgerGroup, RedField } from "./types";

/** 묶음 이름(화면용) */
export const GROUP_LABEL: Record<LedgerGroup, string> = {
  decoction: "탕약",
  cabinet: "약장 품목",
  treatment: "치료",
  extract: "엑스제",
  other: "기타",
};
export const GROUP_ORDER: LedgerGroup[] = ["decoction", "cabinet", "treatment", "extract", "other"];

/** 구분(보험 종류) 후보. 사용자 지정 2026-10-02. 직접 쳐도 된다. */
export const INSURANCE_KINDS = ["보험", "일반", "1종", "2종", "1종지정", "차상1종", "차상2종", "희귀1종", "2종장애", "초진", "재초진", "전화상담", "자보", "산정특례"] as const;

/** 붉은 금액 사유 후보: 접수실 서랍에 돈은 없지만 현금영수증은 끊는 경우(금액은 합계에 그대로 들어감) */
export const PAY_NOTES = ["제로페이", "서울페이", "계좌입금", "기타"] as const;

export const RED_FIELDS: readonly RedField[] = ["cash", "cash_receipt", "card"];

type RedEntryLike = { cash: number; cash_receipt: number; card: number; off_total?: boolean; red_fields?: RedField[] | null };

/**
 * 붉게 표시한 칸(V16, 2026-11-16: 칸마다 따로). red_fields가 없는 옛 줄은 off_total이면 금액 있는 세 칸 모두.
 */
export function redFieldsOf(e: RedEntryLike): RedField[] {
  if (e.red_fields != null) return e.red_fields;
  if (!e.off_total) return [];
  return RED_FIELDS.filter((f) => e[f] !== 0);
}

/** 붉은 칸 금액의 합(참고 표시용). 합계에는 그대로 들어간다. */
export function redAmount(e: RedEntryLike): number {
  return redFieldsOf(e).reduce((s, f) => s + e[f], 0);
}

/** 붉은 칸이 있으면서 금액 있는 칸이 모두 붉으면 소계도 붉게 */
export function allRed(e: RedEntryLike): boolean {
  const red = redFieldsOf(e);
  const nonZero = RED_FIELDS.filter((f) => e[f] !== 0);
  return red.length > 0 && nonZero.every((f) => red.includes(f));
}

/** 기타 칸 한 조각을 읽은 결과 */
export type ParsedItem = {
  raw: string;
  code: string;
  name: string;
  group: LedgerGroup;
  qty: number;
  amount: number | null; // 원
  days: number | null; // 엑스제 일수
  split: number | null; // 분할 수령 횟수
  cabinet_item_id: number | null;
  decoction_kind: DecoctionKind | null;
  /** 엑스제 하루 포 수(약어 표). 보험약 자동 차감용(V15) */
  per_day: number | null;
  /** (F) = free, 무상으로 드린 것. 약장 나감 사유는 서비스. 접수실 2026-10-05 */
  free: boolean;
  unknown: boolean;
};

const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/**
 * 기타 칸 글 → 항목. "전,습,일반(42.#2),소합원3T,리뷰" 같은 글을 쉼표로 나눠 약어 사전에서 찾는다.
 * 괄호 숫자는 만원 금액, #N은 분할 횟수, 숫자(T·알·개)는 수량, N일은 엑스제 일수.
 * "리뷰"는 항목이 아니라 표시(review)로 돌려준다. 모르는 말은 unknown으로 남긴다.
 */
export function parseNote(raw: string, codes: LedgerCode[], cabinetItems: CabinetItem[] = []): { items: ParsedItem[]; review: boolean } {
  const byCode = new Map<string, LedgerCode>();
  for (const c of codes) if (c.active) byCode.set(norm(c.code), c);
  // 재고 품목 이름으로도 찾는다(사용자 2026-11-19 "장부에 적으면 자동으로 재고에 반영"): 약어 표에 없거나 약어가 재고에 연결 안 돼 있어도
  // 품목 이름(삼소음·해수환·대보공진단…)이 같으면 그 품목에서 뺀다. 보험약은 엑스제(N일 × 하루 포 수), 나머지는 개수.
  const byItem = new Map<string, CabinetItem>();
  const ambiguous = new Set<string>();
  for (const it of cabinetItems) if (it.active) {
    const key = norm(it.name);
    if (byItem.has(key)) ambiguous.add(key);
    else byItem.set(key, it);
  }
  // Never guess a stock bucket when visible names are ambiguous.
  for (const key of ambiguous) byItem.delete(key);
  const fromItem = (key: string): LedgerCode | undefined => {
    // Verified clinic dictionary alias, also available when the other clinic has no code.
    // Exact canonical names win; an ambiguous direct name must never fall through.
    const alias = key === "파스" && !ambiguous.has(key) ? "한방파스" : null;
    const it = byItem.get(key) ?? (alias ? byItem.get(alias) : undefined);
    if (!it) return undefined;
    return {
      id: -it.id, code: it.name, name: it.name, group: it.kind === "insured" ? "extract" : "cabinet",
      cabinet_item_id: it.id, decoction_kind: null, per_day: null, active: true, sort_order: 0, created_at: "",
    };
  };
  const lookup = (key: string): LedgerCode | undefined => {
    const c = byCode.get(key);
    if (!c) return fromItem(key);
    // 공동용품의 정확한 이름 연결은 other/treatment 구분이어도 허용한다. 탕약은 제외.
    if (c.group !== "decoction" && !c.cabinet_item_id) {
      const it = byItem.get(norm(c.name)) ?? byItem.get(norm(c.code));
      if (it) return { ...c, cabinet_item_id: it.id, group: it.kind === "insured" ? "extract" : "cabinet" };
    }
    return c;
  };
  const items: ParsedItem[] = [];
  let review = false;

  for (const piece of raw.split(",")) {
    const token = piece.trim();
    if (!token) continue;
    const t = norm(token);
    if (t === "리뷰" || t === "리뷰증정") {
      review = true;
      continue;
    }
    const whole = lookup(t);
    if (whole) {
      items.push(make(token, whole, { qty: 1 }));
      continue;
    }

    let rest = t;
    let days: number | null = null;
    let amount: number | null = null;
    let split: number | null = null;
    let qty = 1;
    let free = false;

    // "소합원30T(F)"처럼 끝의 괄호 영문 꼬리표: F = 무상(free). 다른 글자는 떼고만 읽는다 (원문에는 남음)
    let m = rest.match(/\(([a-z]+)\)$/);
    if (m) {
      free = m[1] === "f";
      rest = rest.slice(0, -m[0].length);
    }

    // "보험(처방)*2"처럼 약어 뒤 *N은 N건
    m = rest.match(/\*(\d+)$/);
    if (m) {
      qty = Number(m[1]);
      rest = rest.slice(0, -m[0].length);
      const again = lookup(rest);
      if (again) {
        items.push(make(token, again, { qty, free }));
        continue;
      }
    }

    m = rest.match(/(\d+)일(?:분)?$/);
    if (m) {
      days = Number(m[1]);
      rest = rest.slice(0, -m[0].length);
    }
    m = rest.match(/#(\d+)$/);
    if (m) {
      split = Number(m[1]);
      rest = rest.slice(0, -m[0].length);
    }
    m = rest.match(/\((\d+)(?:\.#(\d+))?\)$/);
    if (m) {
      amount = Number(m[1]) * 10000;
      if (m[2]) split = Number(m[2]);
      rest = rest.slice(0, -m[0].length);
    }
    m = rest.match(/-[\d.]+(\*\d+)?$/); // mo-0.6, mo-0.6*2 같은 용량 표기는 글자로만 남긴다
    if (m) rest = rest.slice(0, -m[0].length);
    m = rest.match(/(\d+)(t|알|개|장|p)?$/);
    if (m && rest.length > m[0].length) {
      qty = Number(m[1]);
      rest = rest.slice(0, -m[0].length);
    }

    const found = lookup(rest);
    if (!found) {
      items.push({
        raw: token, code: token, name: token, group: "other", qty: 1,
        amount: null, days: null, split: null, cabinet_item_id: null, decoction_kind: null, per_day: null, free, unknown: true,
      });
      continue;
    }
    items.push(make(token, found, { qty, amount, days, split, free }));
  }
  return { items, review };
}

function make(
  raw: string,
  c: LedgerCode,
  p: { qty: number; amount?: number | null; days?: number | null; split?: number | null; free?: boolean },
): ParsedItem {
  return {
    raw,
    code: c.code,
    name: c.name,
    group: c.group,
    qty: p.qty,
    amount: p.amount ?? null,
    days: p.days ?? null,
    split: p.split ?? null,
    cabinet_item_id: c.cabinet_item_id,
    decoction_kind: c.decoction_kind,
    per_day: c.per_day ?? null,
    free: p.free ?? false,
    unknown: false,
  };
}

/**
 * 그날 합계. **붉은 금액(off_total) 줄도 현금·현영·카드·소계에 그대로 더한다**(접수실 2026-11-05: "빨간색 표시만 되고 합계에는 합산").
 * 붉은 줄의 합은 참고용으로 offTotal에 따로 둔다. (2026-10-05~11-04까지는 합계에서 뺐었음 — 폐기)
 */
export function sumEntries(entries: RedEntryLike[]) {
  const t = { cash: 0, cash_receipt: 0, card: 0, subtotal: 0, offTotal: 0 };
  for (const e of entries) {
    t.offTotal += redAmount(e);
    t.cash += e.cash;
    t.cash_receipt += e.cash_receipt;
    t.card += e.card;
  }
  t.subtotal = t.cash + t.cash_receipt + t.card;
  return t;
}

export function sumExpenses(expenses: { amount: number }[]): number {
  return expenses.reduce((s, e) => s + e.amount, 0);
}

/**
 * 하루 마무리 셈(엑셀 아래쪽 합계·입금 줄, 접수실 2026-10-06 "맨 아래쪽에"):
 * total = 소계 − 지출(마이너스 안 됨이 보통) ·
 * deposit(입금) = **병원에 들어온 돈** = 현금 + 현영 − 지출 (붉은 금액도 현금·현영에 들어 있음). 카드는 뺀다.
 * 지출이 크면 **마이너스**가 된다(사용자 2026-10-06 "현장에 들어온 돈은 마이너스일 때가 있다").
 */
export function daySummary(entries: Parameters<typeof sumEntries>[0], expenses: { amount: number }[]) {
  const t = sumEntries(entries);
  const exp = sumExpenses(expenses);
  return { ...t, expenses: exp, total: t.subtotal - exp, deposit: t.cash + t.cash_receipt - exp };
}

/**
 * 달력 칸용 날짜별 요약: 줄 수(정정 줄 제외) · 소계(붉은 금액 포함) · 마감 여부.
 * 장부 제목을 누르면 뜨는 달력에 쓴다(사용자 2026-11-04, 하루씩 넘기지 않고 바로 가게).
 */
export function tallyByDay(
  entries: { day: string; kind: "normal" | "correction" | "refund"; cash: number; cash_receipt: number; card: number; off_total?: boolean }[],
  days: { day: string; closed_at: string | null }[],
): Map<string, { count: number; subtotal: number; closed: boolean }> {
  const out = new Map<string, { count: number; subtotal: number; closed: boolean }>();
  const get = (d: string) => {
    let v = out.get(d);
    if (!v) {
      v = { count: 0, subtotal: 0, closed: false };
      out.set(d, v);
    }
    return v;
  };
  for (const e of entries) {
    const v = get(e.day);
    if (e.kind === "normal") v.count += 1;
    v.subtotal += e.cash + e.cash_receipt + e.card;
  }
  for (const d of days) if (d.closed_at) get(d.day).closed = true;
  return out;
}

/** 그날 다음 번호: 가장 큰 번호 + 1 */
export function nextSeq(entries: { seq: number }[]): number {
  return entries.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
}

export function won(n: number): string {
  return n.toLocaleString("ko-KR");
}

/** "11,000" · "11000원" · "42만" 같은 입력을 원 단위 정수로. 빈 값·이상한 값은 0. */
export function parseWon(s: string): number {
  const t = s.replace(/[,\s원]/g, "");
  if (!t) return 0;
  const m = t.match(/^(\d+(?:\.\d+)?)만$/);
  if (m) return Math.round(Number(m[1]) * 10000);
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** 항목 요약: 이름별 수량 합, 묶음 순(탕약·약장·치료·엑스제·기타) → 수량 많은 순 */
export function itemSummary(items: { name: string; group: LedgerGroup; qty: number }[]): { name: string; group: LedgerGroup; qty: number }[] {
  const map = new Map<string, { name: string; group: LedgerGroup; qty: number }>();
  for (const i of items) {
    const key = `${i.group}:${i.name}`;
    const cur = map.get(key);
    if (cur) cur.qty += i.qty;
    else map.set(key, { name: i.name, group: i.group, qty: i.qty });
  }
  return [...map.values()].sort(
    (a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || b.qty - a.qty || a.name.localeCompare(b.name),
  );
}

/** 칩 색(묶음별) */
export function chipClass(group: LedgerGroup, unknown = false): string {
  if (unknown) return "border-dashed border-red-600 text-red-700";
  if (group === "decoction") return "border-amber-600 bg-amber-50 text-amber-900";
  if (group === "cabinet") return "border-[#06478f] bg-[#f5f8fc] text-[#06366f]";
  return "border-stone-300 bg-white text-stone-700";
}

/** 원문이 (F)로 끝나면 무상 */
export function isFree(raw: string | null | undefined): boolean {
  return /\(f\)\s*$/i.test(raw ?? "");
}

/** 줄 목록에 보여 줄 항목 글: "공진단 5" · "향사평위산 2일" · "일반 탕약 42만원 · 2회 분할" · "소합원 30 무상" */
export function itemLabel(i: { name: string; qty: number; amount: number | null; days: number | null; split: number | null; raw?: string | null; free?: boolean }): string {
  const parts = [i.name];
  if (i.qty > 1) parts.push(String(i.qty));
  if (i.days) parts.push(`${i.days}일`);
  if (i.amount) parts.push(`${i.amount / 10000}만원`);
  if (i.split) parts.push(`${i.split}회 분할`);
  if (i.free ?? isFree(i.raw)) parts.push("무상");
  return parts.join(" ");
}
