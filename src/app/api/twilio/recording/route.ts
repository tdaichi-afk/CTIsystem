import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { forbidden, readTwilioForm } from "@/lib/twilio";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** 録音完了コールバック: Twilio の録音を Supabase Storage (call-recordings) へ保存 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const recordId = new URL(req.url).searchParams.get("recordId") || "";
  if (!recordId || params.RecordingStatus !== "completed" || !params.RecordingUrl) return NextResponse.json({ ok: true });

  const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
  const res = await fetch(`${params.RecordingUrl}.mp3`, { headers: { Authorization: `Basic ${auth}` } });
  if (!res.ok) return NextResponse.json({ error: "recording download failed" }, { status: 502 });
  const buf = Buffer.from(await res.arrayBuffer());
  const db = getAdminSupabase();
  const path = `${recordId}/${params.RecordingSid}.mp3`;
  const up = await db.storage.from("call-recordings").upload(path, buf, { contentType: "audio/mpeg", upsert: true });
  if (up.error) return NextResponse.json({ error: up.error.message }, { status: 500 });
  await db.from("call_records").update({ recording_url: `call-recordings/${path}` }).eq("id", recordId);
  return NextResponse.json({ ok: true });
}
