"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import AuthGate from "@/components/AuthGate";
import AppHeader from "@/components/AppHeader";
import HappyCallRow from "@/components/HappyCallRow";
import RecontactPanel from "@/components/RecontactPanel";
import { RECONTACT_NAME } from "@/lib/recontactRules";
import { canUseRecontacts } from "@/lib/recontacts";
import { listCompletedHappyCalls, type CompletedHappyCallRow, listOpenHappyCalls } from "@/lib/happyCalls";
import { bucketHappyCalls, matchesCompletedHappyCall } from "@/lib/happyCallRules";
import { listTemplates } from "@/lib/templates";
import { todayISO, weekdayKo } from "@/lib/dates";
import type { HappyCallRow as Row, Template } from "@/lib/types";

function groupRows(rows: Row[]): { date: string; rows: Row[] }[] {
  const m = new Map<string, Row[]>();
  for (const r of rows) m.set(r.due_date, [...(m.get(r.due_date) ?? []), r]);
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({ date, rows }));
}

function Board() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [completedRows, setCompletedRows] = useState<CompletedHappyCallRow[] | null>(null);
  const [completedError, setCompletedError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showCompleted, setShowCompleted] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState<string | null>(null);
  const today = todayISO();

  const loadCompleted = useCallback(() => {
    setCompletedError(null);
    listCompletedHappyCalls().then(setCompletedRows).catch((e: Error) => setCompletedError(e.message));
  }, []);

  useEffect(() => { if (showCompleted) loadCompleted(); }, [showCompleted, loadCompleted]);

  const load = useCallback(() => {
    listOpenHappyCalls()
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
    listTemplates("weekly").then(setTemplates).catch(() => setTemplates([]));
  }, [load]);

  if (error) return <p className="p-6 text-red-600">{error}</p>;
  if (!rows) return <p className="p-6 text-stone-500">불러오는 중…</p>;

  const { today: todays, upcoming } = bucketHappyCalls(rows, today);

  return (
    <div className="space-y-8">
      <section className="space-y-3 rounded-lg border border-stone-200 bg-stone-50 p-4">
        <button type="button" className="font-bold underline" aria-expanded={showCompleted} onClick={() => setShowCompleted((v) => !v)}>완료한 해피콜 찾기 · 추가 기록</button>
        {showCompleted && <>
          <p className="text-sm text-stone-600">늦은 답변은 완료한 항목에 추가하세요. 기존 완료 결과·날짜·담당자는 그대로 유지됩니다.</p>
          <input aria-label="완료한 해피콜 검색" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="환자 이름, 전화번호, 기록 내용, 담당자, 날짜" className="w-full rounded border border-stone-300 px-3 py-2 text-sm" />
          {completedError ? <p role="alert" className="text-sm text-red-700">{completedError} <button type="button" onClick={loadCompleted} className="underline">다시 불러오기</button></p> : completedRows === null ? <p className="text-sm text-stone-500">완료 기록 불러오는 중…</p> : <>
            <p className="text-sm text-stone-500">{completedRows.filter((r) => matchesCompletedHappyCall(r, query)).length}건 · 완료일 최신순</p>
            <div className="max-h-[36rem] space-y-2 overflow-y-auto">
              {completedRows.filter((r) => matchesCompletedHappyCall(r, query)).sort((a, b) => (b.last?.created_at ?? b.created_at).localeCompare(a.last?.created_at ?? a.created_at)).map((r) => <HappyCallRow key={r.id} row={r} today={today} onDone={loadCompleted} />)}
            </div>
          </>}
        </>}
      </section>
      <section>
        <h2 className="mb-2 font-bold">오늘 연락할 환자 ({todays.length})</h2>
        {todays.length === 0 && (
          <p className="rounded-lg border border-stone-200 bg-white p-6 text-center text-stone-600">
            오늘 연락할 환자가 없습니다
          </p>
        )}
        <div className="space-y-2">
          {todays.map((r) => (
            <HappyCallRow key={r.id} row={r} today={today} templates={templates} onDone={load} />
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-bold text-stone-700">이번 주 (내일부터 7일, {upcoming.length})</h2>
        <div className="space-y-4">
          {upcoming.length === 0 && <p className="text-sm text-stone-500">7일 안에 예정된 해피콜이 없습니다</p>}
          {groupRows(upcoming).map((g) => (
            <div key={g.date}>
              <p className="mb-1 text-sm text-stone-500">
                {g.date} ({weekdayKo(g.date)})
              </p>
              <div className="space-y-2">
                {g.rows.map((r) => (
                  <HappyCallRow key={r.id} row={r} today={today} templates={templates} onDone={load} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/**
 * 해피콜 화면의 두 탭 (사용자 2026-11-11: 왼쪽 메뉴를 늘리지 않게 해피콜 안에 둔다).
 * - 해피콜: 처방마다 두 번, 약 드시는 중의 연락
 * - 재진콜: 한약 드신 뒤 시간이 지난 분을 재진으로 다시 모시는 연락 (/happy-calls?tab=recontact 로 바로 열림)
 */
function Screen() {
  const [recontactEnabled, setRecontactEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    canUseRecontacts().then((enabled) => { if (active) setRecontactEnabled(enabled); });
    return () => { active = false; };
  }, []);
  const [tab, setTab] = useState<"happy" | "recontact">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "recontact" ? "recontact" : "happy",
  );
  const today = todayISO();
  const tabClass = (on: boolean) => `border-b-2 px-1 pb-1 text-xl font-bold ${on ? "border-stone-900" : "border-transparent text-stone-400"}`;
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-4">
      <div className="flex items-baseline justify-between">
        <h1 className="flex items-baseline gap-5">
          <button type="button" className={tabClass(tab === "happy")} onClick={() => setTab("happy")}>
            해피콜
          </button>
          {recontactEnabled === true && (
            <button type="button" className={tabClass(tab === "recontact")} onClick={() => setTab("recontact")}>
              {RECONTACT_NAME}
            </button>
          )}
        </h1>
        <div className="flex items-baseline gap-3">
          <Link href="/patients/new" className="rounded bg-stone-900 px-3 py-1.5 text-sm text-white">
            환자 등록
          </Link>
          <p className="text-sm text-stone-500">{today}</p>
        </div>
      </div>
      {tab === "happy" ? <Board /> : recontactEnabled === true ? <RecontactPanel /> : (
        <p role={recontactEnabled === null ? "status" : "alert"} className="text-stone-600">
          {recontactEnabled === null ? "병원 확인 중…" : `${RECONTACT_NAME}은 현재 다담에스한의원에서만 사용할 수 있습니다. 해피콜 탭을 이용해 주세요.`}
        </p>
      )}
    </main>
  );
}

export default function HappyCallsPage() {
  return (
    <AuthGate>
      {() => (
        <>
          <AppHeader />
          <Screen />
        </>
      )}
    </AuthGate>
  );
}
