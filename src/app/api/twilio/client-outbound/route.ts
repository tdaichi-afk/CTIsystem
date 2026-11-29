import { getAdminSupabase } from "@/lib/supabase/admin";
import { VoiceResponse, addMonitorStream, appUrl, buildDialTo, forbidden, readTwilioForm, twimlResponse } from "@/lib/twilio";

export const dynamic = "force-dynamic";

/**
 * TwiML App の Voice URL。ブラウザ（Twilio Device）からの発信を顧客番号へ接続する。
 * Device.connect({ params: { recordId } }) で呼ばれる。
 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const vr = new VoiceResponse();
  const recordId = params.recordId || "";
  const identity = (params.From || params.Caller || "").replace(/^client:/, "");
  const db = getAdminSupabase();

  const { data: rec } = await db.from("call_records").select("*").eq("id", recordId).maybeSingle();
  if (!rec || rec.ended_at || rec.assigned_operator_id !== identity) {
    vr.say({ language: "ja-JP", voice: "Polly.Mizuki" }, "発信できませんでした。");
    vr.hangup();
    return twimlResponse(vr.toString());
  }
  await db.from("call_records").update({ twilio_call_sid: params.CallSid }).eq("id", recordId);

  addMonitorStream(vr, recordId, "operator");
  const target = buildDialTo(rec.phone_number, rec.carrier_mode);
  const dial = vr.dial({
    callerId: process.env.TWILIO_PHONE_NUMBER,
    timeout: 30,
    record: "record-from-answer-dual",
    recordingStatusCallback: appUrl(`/api/twilio/recording?recordId=${recordId}`),
    recordingStatusCallbackEvent: ["completed"],
    action: appUrl(`/api/twilio/dial-result?recordId=${recordId}&src=client`),
  });
  const statusCallback = appUrl(`/api/twilio/status?recordId=${recordId}`);
  if (target.isSip) {
    dial.sip({ statusCallback, statusCallbackEvent: ["answered", "completed"] }, target.to);
  } else {
    dial.number({ statusCallback, statusCallbackEvent: ["answered", "completed"], byoc: target.byoc }, target.to);
  }
  return twimlResponse(vr.toString());
}
