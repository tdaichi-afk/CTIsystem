"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button, Card, Input, PageHeader, Table } from "@/components/ui";
import { useTwilio } from "@/components/twilio-provider";
import { formatYen } from "@/lib/utils";
import { toCsvWithBom } from "@/lib/csv";
import type { AppUser } from "@/lib/types";

type Row = { user_id: string | null; list_id: string | null; calls: number; connected: number; talk_sec: number; usage_fee: number };
type Agg = { key: string; label: string; calls: number; connected: number; talk_sec: number; usage_fee: number };

/** 日本時間の月 "YYYY-MM" → [月初, 翌月初) の ISO */
function monthRange(ym: string): [string, string] {
  const [y, m] = ym.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1) - 9 * 3600_000);
  const to = new Date(Date.UTC(y, m, 1) - 9 * 3600_000);
  return [from.toISOString(), to.toISOString()];
}
const thisMonth = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
const minutes = (sec: number) => `${Math.ceil(sec / 60).toLocaleString()}分`;

function aggregate(rows: Row[], keyOf: (r: Row) => string, labelOf: (k: string) => string): Agg[] {
  const m = new Map<string, Agg>();
  for (const r of rows) {
    const k = keyOf(r);
    const a = m.get(k) ?? { key: k, label: labelOf(k), calls: 0, connected: 0, talk_sec: 0, usage_fee: 0 };
    a.calls += Number(r.calls);
    a.connected += Number(r.connected);
    a.talk_sec += Number(r.talk_sec);
    a.usage_fee += Number(r.usage_fee);
    m.set(k, a);
  }
  return [...m.values()].sort((a, b) => b.usage_fee - a.usage_fee);
}

export default function UsagePage() {
  const { user } = useTwilio();
  const isAdmin = user.role === "admin";
  const [month, setMonth] = React.useState(thisMonth());
  const [rows, setRows] = React.useState<Row[]>([]);
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [lists, setLists] = React.useState<{ id: string; name: string; category: string | null }[]>([]);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const sb = getBrowserSupabase();
    const [from, to] = monthRange(month);
    Promise.all([
      sb.rpc("usage_summary", { p_from: from, p_to: to }),
      sb.from("users").select("*"),
      isAdmin ? sb.from("call_lists").select("id,name,category") : Promise.resolve({ data: [], error: null }),
    ]).then(([s, u, l]) => {
      if (s.error) {
        setError(s.error.code === "PGRST202" || s.error.code === "42883" ? "利用料金を表示するには、Supabase で supabase/migrations/0004_usage_fee.sql を実行してください。" : s.error.message);
        setRows([]);
      } else {
        setError(null);
        setRows((s.data ?? []) as Row[]);
      }
      setUsers((u.data ?? []) as AppUser[]);
      setLists((l.data ?? []) as typeof lists);
    });
  }, [month, isAdmin]);

  const userName = (id: string) => (id ? users.find((u) => u.id === id)?.name ?? "（削除済み）" : "担当者なし（AI・グループ）");
  const listLabel = (id: string) => {
    if (!id) return "リストなし（個別発信・CSVタスク）";
    const l = lists.find((x) => x.id === id);
    return l ? (l.category ? `${l.category} ／ ${l.name}` : l.name) : "（削除済みのリスト）";
  };
  const byUser = aggregate(rows, (r) => r.user_id ?? "", userName);
  const byList = aggregate(rows, (r) => r.list_id ?? "", listLabel);
  const total = aggregate(rows, () => "all", () => "合計")[0];

  function download() {
    const headers = ["月", "区分", "名前", "発信数", "接続数", "通話時間(分)", "利用料金(円)"];
    const line = (kind: string, a: Agg) => [month, kind, a.label, a.calls, a.connected, Math.ceil(a.talk_sec / 60), Math.round(a.usage_fee)];
    const csv = toCsvWithBom(headers, [...byUser.map((a) => line("メンバー", a)), ...(isAdmin ? byList.map((a) => line("リスト", a)) : [])]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `利用料金_${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const table = (title: string, data: Agg[]) => (
    <Card className="mb-4">
      <div className="border-b px-4 py-2 text-sm font-medium">{title}</div>
      <Table>
        <thead>
          <tr>
            <th>名前</th>
            <th className="text-right">発信数</th>
            <th className="text-right">接続数</th>
            <th className="text-right">通話時間</th>
            <th className="text-right">利用料金</th>
          </tr>
        </thead>
        <tbody>
          {data.map((a) => (
            <tr key={a.key}>
              <td>{a.label}</td>
              <td className="text-right">{a.calls.toLocaleString()}</td>
              <td className="text-right">{a.connected.toLocaleString()}</td>
              <td className="text-right">{minutes(a.talk_sec)}</td>
              <td className="text-right font-semibold">{formatYen(a.usage_fee)}</td>
            </tr>
          ))}
          {data.length === 0 && (
            <tr>
              <td colSpan={5} className="py-8 text-center text-slate-400">
                この月の通話はありません
              </td>
            </tr>
          )}
        </tbody>
      </Table>
    </Card>
  );

  return (
    <div>
      <PageHeader
        title="利用料金"
        description={
          isAdmin
            ? "通話ごとの利用料金（推定通話原価）を月別にメンバー・リストで集計します。"
            : "あなたが発信・通話した分の利用料金です。"
        }
        actions={
          <div className="flex items-center gap-2">
            <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-40" />
            <Button variant="outline" onClick={download} disabled={!rows.length}>
              <Download className="h-4 w-4" />
              CSV
            </Button>
          </div>
        }
      />
      {error && <Card className="mb-4 p-4 text-sm text-amber-800">{error}</Card>}
      <div className="mb-4 grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          { label: "利用料金", value: formatYen(total?.usage_fee ?? 0) },
          { label: "発信数", value: (total?.calls ?? 0).toLocaleString() },
          { label: "接続数", value: (total?.connected ?? 0).toLocaleString() },
          { label: "通話時間", value: minutes(total?.talk_sec ?? 0) },
        ].map((k) => (
          <Card key={k.label} className="p-4">
            <div className="text-xs text-slate-500">{k.label}</div>
            <div className="mt-1 text-2xl font-bold">{k.value}</div>
          </Card>
        ))}
      </div>
      {table("メンバー別", byUser)}
      {isAdmin && table("リスト別（カテゴリー ／ リスト名）", byList)}
    </div>
  );
}
