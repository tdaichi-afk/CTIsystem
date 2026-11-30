import Link from "next/link";
import { PhoneOutgoing, PhoneCall, Headphones, CalendarCheck, JapaneseYen } from "lucide-react";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { fetchAll } from "@/lib/filters";
import { formatDateTime, formatYen, startOfTodayJstIso } from "@/lib/utils";
import { AI_MODE_LABELS, END_REASON_LABELS } from "@/lib/constants";
import { StatusBadge } from "@/components/status-badge";
import type { CallRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const db = getAdminSupabase();
  const since = startOfTodayJstIso();
  const [today, { data: recent }, { count: runningTasks }, { count: checkedIn }] = await Promise.all([
    fetchAll<Pick<CallRecord, "connection_status" | "handoff_status" | "result_status" | "estimated_cost_jpy" | "usage_fee_jpy" | "ai_mode">>((from, to) =>
      db
        .from("call_records")
        .select("connection_status,handoff_status,result_status,estimated_cost_jpy,usage_fee_jpy,ai_mode")
        .gte("started_at", since)
        .range(from, to),
    ),
    db.from("call_records").select("*").order("started_at", { ascending: false }).limit(10),
    db.from("call_tasks").select("id", { count: "exact", head: true }).eq("status", "running"),
    db.from("users").select("id", { count: "exact", head: true }).eq("is_checked_in", true),
  ]);

  const dialed = today.length;
  const connected = today.filter((r) => r.connection_status === "connected").length;
  const handoffs = today.filter((r) => r.handoff_status === "transferred" || r.handoff_status === "direct_connected").length;
  const appointments = today.filter((r) => r.result_status === "appointment").length;
  const cost = today.reduce((s, r) => s + Number(r.estimated_cost_jpy || 0), 0);
  const fee = today.reduce((s, r) => s + Number(r.usage_fee_jpy || 0), 0);
  const aiCount = today.filter((r) => r.ai_mode === "ai_hybrid").length;

  const kpis = [
    { label: "本日の発信数", value: dialed.toLocaleString(), sub: `AI ${aiCount} / 人間直接 ${dialed - aiCount}`, icon: PhoneOutgoing },
    { label: "接続数", value: connected.toLocaleString(), sub: dialed ? `接続率 ${((connected / dialed) * 100).toFixed(1)}%` : "—", icon: PhoneCall },
    { label: "オペレーター引き継ぎ数", value: handoffs.toLocaleString(), sub: connected ? `接続の ${((handoffs / connected) * 100).toFixed(1)}%` : "—", icon: Headphones },
    { label: "アポ獲得数", value: appointments.toLocaleString(), sub: connected ? `接続あたり ${((appointments / connected) * 100).toFixed(1)}%` : "—", icon: CalendarCheck },
    {
      label: "本日の利用料金",
      value: formatYen(fee),
      sub: `推定原価 ${formatYen(cost)}${appointments ? ` ・ 1アポあたり ${formatYen(fee / appointments)}` : ""}`,
      icon: JapaneseYen,
      href: "/usage",
    },
  ];

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-xl font-bold">ダッシュボード</h1>
        <p className="mt-1 text-sm text-slate-500">
          本日の実績（日本時間 0:00 から）・発信中タスク {runningTasks ?? 0} 件・チェックイン中オペレーター {checkedIn ?? 0} 名
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs text-slate-500">
              {k.label}
              <k.icon className="h-4 w-4" />
            </div>
            <div className="mt-2 text-2xl font-bold">{k.value}</div>
            <div className="mt-1 text-xs text-slate-500">{k.sub}</div>
            {"href" in k && k.href && (
              <Link href={k.href} className="mt-1 inline-block text-xs text-slate-500 hover:underline">
                月別・メンバー別を見る →
              </Link>
            )}
          </div>
        ))}
      </div>

      <div className="mt-8 rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="font-semibold">最近の通話</h2>
          <Link href="/records" className="text-sm text-slate-500 hover:underline">
            すべて見る →
          </Link>
        </div>
        <table className="w-full text-sm [&_td]:px-4 [&_td]:py-2 [&_th]:px-4 [&_th]:py-2 [&_th]:text-left [&_th]:text-xs [&_th]:text-slate-500">
          <thead className="bg-slate-50">
            <tr>
              <th>日時</th>
              <th>会社名</th>
              <th>モード</th>
              <th>終了理由</th>
              <th>結果</th>
            </tr>
          </thead>
          <tbody>
            {((recent ?? []) as CallRecord[]).map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td>{formatDateTime(r.started_at)}</td>
                <td>{r.company_name || r.phone_number}</td>
                <td>{AI_MODE_LABELS[r.ai_mode]}</td>
                <td>{r.ended_at ? END_REASON_LABELS[r.end_reason ?? ""] ?? "—" : "通話中"}</td>
                <td>
                  <StatusBadge status={r.result_status} />
                </td>
              </tr>
            ))}
            {(recent ?? []).length === 0 && (
              <tr>
                <td colSpan={5} className="py-8 text-center text-slate-400">
                  まだ通話はありません
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
