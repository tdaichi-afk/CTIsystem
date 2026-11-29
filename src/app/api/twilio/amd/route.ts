import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { forbidden, getTwilio, readTwilioForm } from "@/lib/twilio";

export const dynamic = "force-dynamic";

/** 非同期留守電判定（AMD）: 機械応答なら即切断して end_reason=robot */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const recordId = new URL(req.url).searchParams.get("recordId") || "";
  const answeredBy = params.AnsweredBy || "";
  if (recordId && (answeredBy.startsWith("machine") || answeredBy === "fax")) {
    const db = getAdminSupabase();
    await db
      .from("call_records")
      .update({ end_reason: "robot", result_status: "no_answer" })
      .eq("id", recordId)
      .is("ended_at", null);
    try {
      await getTwilio().calls(params.CallSid).update({ status: "completed" });
    } catch (e) {
      console.warn("AMD hangup failed", e);
    }
  }
  return NextResponse.json({ ok: true });
}
