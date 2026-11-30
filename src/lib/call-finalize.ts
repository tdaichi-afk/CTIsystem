import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { estimateCostJpy, usageFeeJpy, type BillingRates } from "./twilio";
import { summarizeTranscript } from "./claude";
import type { CallRecord } from "./types";

const TERMINAL = new Set(["completed", "busy", "no-answer", "failed", "canceled"]);

export function isTerminal(status: string): boolean {
  return TERMINAL.has(status);
}

/**
 * 通話終了時の共通処理:
 * call_records（終了理由・通話秒数・原価・利用料金）、task_leads、customers（latest_status・架電回数・最終架電日時）を同期し、
 * 文字起こしがあれば終話後に AI 要約を保存する。
 */
export async function finalizeCall(
  db: SupabaseClient,
  recordId: string,
  twilioStatus: string,
  durationSec: number,
): Promise<void> {
  const { data } = await db.from("call_records").select("*").eq("id", recordId).maybeSingle();
  if (!data) return;
  const rec = data as CallRecord;
  if (rec.ended_at) return; // 二重処理防止

  const connected = rec.connection_status === "connected" || (twilioStatus === "completed" && durationSec > 0);
  let endReason = rec.end_reason;
  if (!endReason) {
    if (twilioStatus === "failed") endReason = "invalid_number";
    else if (["no-answer", "busy", "canceled"].includes(twilioStatus) || !connected) endReason = "no_answer_timeout";
    else endReason = "normal";
  }
  let resultStatus = rec.result_status;
  if (!resultStatus && (!connected || endReason === "robot")) resultStatus = "no_answer";

  // AI 区間の秒数: オペレーター通話以外
  const aiSec = rec.ai_mode === "ai_hybrid" ? Math.max(0, durationSec - (rec.operator_talk_sec || 0)) : 0;
  const cost = estimateCostJpy({ durationSec, carrierMode: rec.carrier_mode, aiMode: rec.ai_mode, aiSec });
  // 利用料金は終話時点の単価で確定（billing_settings が無い＝0004 未実行なら保存しない）
  const { data: rates } = await db.from("billing_settings").select("*").eq("id", 1).maybeSingle();
  const fee = rates ? usageFeeJpy(rates as BillingRates, { durationSec, carrierMode: rec.carrier_mode, aiMode: rec.ai_mode, aiSec }) : null;

  const endedAt = new Date().toISOString();
  const { data: updated } = await db
    .from("call_records")
    .update({
      ended_at: endedAt,
      duration_sec: durationSec,
      connection_status: connected ? "connected" : "unconnected",
      end_reason: endReason,
      result_status: resultStatus,
      estimated_cost_jpy: cost,
      ...(fee !== null ? { usage_fee_jpy: fee } : {}),
      handoff_status: rec.handoff_status === "triggered_unanswered" ? "transfer_failed" : rec.handoff_status,
    })
    .eq("id", recordId)
    .is("ended_at", null)
    .select("id");
  if (!updated?.length) return;

  if (rec.lead_id) {
    await db.from("task_leads").update({ call_status: connected ? "connected" : "unconnected" }).eq("id", rec.lead_id);
  }
  await db.rpc("sync_customer_after_call", {
    p_customer_id: rec.customer_id,
    p_status: resultStatus,
    p_called_at: rec.started_at,
  });

  if (connected) {
    after(async () => {
      // メディアサーバーの最終文字起こしが書き込まれるのを少し待つ
      await new Promise((r) => setTimeout(r, 4000));
      const { data: latest } = await db.from("call_records").select("transcript_full, ai_summary").eq("id", recordId).maybeSingle();
      if (!latest || latest.ai_summary) return;
      const summary = await summarizeTranscript(latest.transcript_full ?? []);
      if (summary) await db.from("call_records").update({ ai_summary: summary }).eq("id", recordId);
    });
  }
}
