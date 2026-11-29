import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { forbidden, readTwilioForm } from "@/lib/twilio";
import { finalizeCall, isTerminal } from "@/lib/call-finalize";

export const dynamic = "force-dynamic";

/** 通話ステータスコールバック: 応答・終了時に call_records / task_leads / customers を同期 */
export async function POST(req: Request) {
  const { params, valid } = await readTwilioForm(req);
  if (!valid) return forbidden();
  const recordId = new URL(req.url).searchParams.get("recordId") || "";
  if (!recordId) return NextResponse.json({ ok: true });
  const db = getAdminSupabase();
  const status = params.CallStatus;

  if (status === "in-progress" || status === "answered") {
    await db.from("call_records").update({ connection_status: "connected" }).eq("id", recordId).is("ended_at", null);
    const { data: rec } = await db.from("call_records").select("lead_id").eq("id", recordId).maybeSingle();
    if (rec?.lead_id) await db.from("task_leads").update({ call_status: "connected" }).eq("id", rec.lead_id);
  } else if (isTerminal(status)) {
    await finalizeCall(db, recordId, status, Number(params.CallDuration || params.DialCallDuration || 0));
  }
  return NextResponse.json({ ok: true });
}
