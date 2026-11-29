import { getAdminSupabase } from "@/lib/supabase/admin";
import { VoiceResponse, forbidden, readTwilioForm, twimlResponse } from "@/lib/twilio";

export const dynamic = "force-dynamic";

/** ai_hybrid 用: 応答と同時に Media Streams（双方向）へ接続 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const recordId = new URL(req.url).searchParams.get("recordId") || "";
  const db = getAdminSupabase();
  const vr = new VoiceResponse();

  const { data: rec } = await db.from("call_records").select("id").eq("id", recordId).maybeSingle();
  if (!rec || !process.env.MEDIA_STREAM_WS_URL) {
    vr.hangup();
    return twimlResponse(vr.toString());
  }
  await db
    .from("call_records")
    .update({ connection_status: "connected", twilio_call_sid: params.CallSid })
    .eq("id", recordId);

  const connect = vr.connect();
  const stream = connect.stream({ url: process.env.MEDIA_STREAM_WS_URL, name: `ai-${recordId}` });
  stream.parameter({ name: "recordId", value: recordId });
  stream.parameter({ name: "mode", value: "ai" });
  return twimlResponse(vr.toString());
}
