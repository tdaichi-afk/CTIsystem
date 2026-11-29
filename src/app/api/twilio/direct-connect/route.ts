import { getAdminSupabase } from "@/lib/supabase/admin";
import { VoiceResponse, addDialClients, addMonitorStream, forbidden, readTwilioForm, twimlResponse } from "@/lib/twilio";
import { pickOperatorsForCall } from "@/lib/operators";

export const dynamic = "force-dynamic";

/** human_direct（AIなし）用: 相手が応答した瞬間に空きオペレーターのブラウザへ直接接続 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const recordId = new URL(req.url).searchParams.get("recordId") || "";
  const db = getAdminSupabase();
  const vr = new VoiceResponse();

  const { data: rec } = await db.from("call_records").select("*").eq("id", recordId).maybeSingle();
  if (!rec) {
    vr.hangup();
    return twimlResponse(vr.toString());
  }
  const { data: task } = rec.task_id
    ? await db.from("call_tasks").select("*").eq("id", rec.task_id).maybeSingle()
    : { data: null };

  const operators = await pickOperatorsForCall(db, task, rec.assigned_operator_id);
  if (operators.length === 0) {
    await db
      .from("call_records")
      .update({ connection_status: "connected", handoff_status: "transfer_failed", twilio_call_sid: params.CallSid })
      .eq("id", recordId);
    vr.say({ language: "ja-JP", voice: "Polly.Mizuki" }, "お電話ありがとうございます。ただいま担当者が席を外しております。改めてご連絡いたします。失礼いたします。");
    vr.hangup();
    return twimlResponse(vr.toString());
  }

  await db
    .from("call_records")
    .update({
      connection_status: "connected",
      handoff_status: "direct_connected",
      assigned_operator_id: operators[0],
      twilio_call_sid: params.CallSid,
    })
    .eq("id", recordId);

  const enableTranscription = task ? task.enable_live_transcription : true;
  if (enableTranscription) addMonitorStream(vr, recordId);
  addDialClients(vr, operators, recordId, { timeout: 20 });
  return twimlResponse(vr.toString());
}
