import { getAdminSupabase } from "@/lib/supabase/admin";
import { VoiceResponse, forbidden, readTwilioForm, twimlResponse } from "@/lib/twilio";
import { releaseRinging } from "@/lib/operators";

export const dynamic = "force-dynamic";

/** <Dial action> の結果: オペレーター通話秒数の保存、未応答時の引き継ぎ失敗処理 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const sp = new URL(req.url).searchParams;
  const recordId = sp.get("recordId") || "";
  const fromBrowser = sp.get("src") === "client";
  const db = getAdminSupabase();
  const vr = new VoiceResponse();
  const status = params.DialCallStatus;
  const talkSec = Number(params.DialCallDuration || 0);

  const { data: rec } = await db.from("call_records").select("id,assigned_operator_id,handoff_status,operator_talk_sec").eq("id", recordId).maybeSingle();
  if (rec && fromBrowser) {
    // ブラウザ発信（オペレーター→顧客）: 顧客側の応答状況は status コールバックで処理
    if (status === "completed" || status === "answered") {
      await db.from("call_records").update({ operator_talk_sec: talkSec }).eq("id", recordId);
    }
    vr.hangup();
  } else if (rec) {
    if (status === "completed" || status === "answered") {
      await db
        .from("call_records")
        .update({ operator_talk_sec: (rec.operator_talk_sec || 0) + talkSec })
        .eq("id", recordId);
      vr.hangup();
    } else {
      await db.from("call_records").update({ handoff_status: "transfer_failed" }).eq("id", recordId);
      if (rec.assigned_operator_id) await releaseRinging(db, [rec.assigned_operator_id]);
      vr.say({ language: "ja-JP", voice: "Polly.Mizuki" }, "申し訳ございません。ただいま担当者が対応できません。改めてご連絡いたします。");
      vr.hangup();
    }
  } else {
    vr.hangup();
  }
  return twimlResponse(vr.toString());
}
