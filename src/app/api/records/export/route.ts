import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { applyRecordFilters, fetchAll, recordFiltersFromSearchParams } from "@/lib/filters";
import { toCsvWithBom } from "@/lib/csv";
import { AI_MODE_LABELS, CONNECTION_LABELS, END_REASON_LABELS, HANDOFF_LABELS, STATUS_LABELS } from "@/lib/constants";
import { formatAppointment, formatDateTime } from "@/lib/utils";
import type { CallRecord } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** 絞り込んだ通話履歴を UTF-8 BOM付き CSV で一括ダウンロード */
export async function GET(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const filters = recordFiltersFromSearchParams(new URL(req.url).searchParams);
  const db = getAdminSupabase();

  const [records, { data: users }, { data: tasks }] = await Promise.all([
    fetchAll<CallRecord>((from, to) =>
      applyRecordFilters(db.from("call_records").select("*"), filters).order("started_at", { ascending: false }).range(from, to),
    ),
    db.from("users").select("id,name"),
    db.from("call_tasks").select("id,name"),
  ]);
  const userName = new Map((users ?? []).map((u) => [u.id, u.name]));
  const taskName = new Map((tasks ?? []).map((t) => [t.id, t.name]));

  const headers = [
    "発信日時", "終了日時", "タスク名", "架電モード", "会社名", "電話番号", "担当オペレーター", "回線",
    "接続状況", "終了理由", "引き継ぎ", "結果ステータス", "フォロー", "通話秒数", "オペレーター通話秒数",
    "利用料金(円)", "商談日時", "AI要約", "オペレーターメモ", "文字起こし", "録音",
  ];
  const rows = records.map((r) => [
    formatDateTime(r.started_at),
    formatDateTime(r.ended_at),
    r.task_id ? taskName.get(r.task_id) ?? "" : "個別発信",
    AI_MODE_LABELS[r.ai_mode] ?? r.ai_mode,
    r.company_name,
    r.phone_number,
    r.assigned_operator_id ? userName.get(r.assigned_operator_id) ?? "" : "",
    r.carrier_mode === "byoc_sip" ? "BYOC" : "Twilio",
    CONNECTION_LABELS[r.connection_status] ?? r.connection_status,
    r.end_reason ? END_REASON_LABELS[r.end_reason] ?? r.end_reason : "",
    HANDOFF_LABELS[r.handoff_status] ?? r.handoff_status,
    r.result_status ? STATUS_LABELS[r.result_status] : "",
    r.follow_up_status === "followed" ? "対応済み" : "未対応",
    r.duration_sec,
    r.operator_talk_sec,
    r.estimated_cost_jpy,
    formatAppointment(r.appointment_at, r.appointment_note),
    r.ai_summary ?? "",
    r.operator_memo ?? "",
    (r.transcript_full ?? []).map((t) => `[${t.role}] ${t.text}`).join(" / "),
    r.recording_url ? "あり" : "",
  ]);
  const csv = toCsvWithBom(headers, rows);
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="call_records_${stamp}.csv"; filename*=UTF-8''${encodeURIComponent(`通話履歴_${stamp}.csv`)}`,
    },
  });
}
