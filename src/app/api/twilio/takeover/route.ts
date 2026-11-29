import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { VoiceResponse, addDialClients, addMonitorStream, getTwilio } from "@/lib/twilio";

export const dynamic = "force-dynamic";

/** 1クリック有人切替: AI 通話を即座にオペレーターのブラウザ通話へ切り替える */
export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const { recordId } = (await req.json()) as { recordId?: string };
  if (!recordId) return NextResponse.json({ error: "recordId は必須です" }, { status: 400 });
  const db = getAdminSupabase();

  // 先着1名のみ切替可能（条件付き更新で競合を防ぐ）
  const { data: claimed } = await db
    .from("call_records")
    .update({ handoff_status: "transferred", assigned_operator_id: auth.user.id })
    .eq("id", recordId)
    .is("ended_at", null)
    .in("handoff_status", ["not_triggered", "triggered_unanswered"])
    .select("id, twilio_call_sid, task_id")
    .maybeSingle();
  if (!claimed) {
    return NextResponse.json({ error: "この通話は既に他のオペレーターが対応したか、終了しています" }, { status: 409 });
  }
  if (!claimed.twilio_call_sid) {
    return NextResponse.json({ error: "通話SIDが見つかりません" }, { status: 409 });
  }

  const { data: task } = claimed.task_id
    ? await db.from("call_tasks").select("enable_live_transcription, script_id").eq("id", claimed.task_id).maybeSingle()
    : { data: null };
  let timeLimit: number | undefined;
  if (task?.script_id) {
    const { data: script } = await db.from("scripts").select("settings").eq("id", task.script_id).maybeSingle();
    timeLimit = script?.settings?.max_operator_sec || undefined;
  }

  await db.from("users").update({ status: "ringing" }).eq("id", auth.user.id);

  const vr = new VoiceResponse();
  if (task?.enable_live_transcription ?? true) addMonitorStream(vr, recordId);
  addDialClients(vr, [auth.user.id], recordId, { timeout: 15, timeLimit });

  const started = Date.now();
  try {
    await getTwilio().calls(claimed.twilio_call_sid).update({ twiml: vr.toString() });
  } catch (e) {
    await db.from("call_records").update({ handoff_status: "transfer_failed" }).eq("id", recordId);
    await db.from("users").update({ status: "idle" }).eq("id", auth.user.id);
    return NextResponse.json({ error: `切替に失敗しました: ${e instanceof Error ? e.message : e}` }, { status: 502 });
  }
  await db.rpc("append_transcript", {
    p_record_id: recordId,
    p_entry: { role: "system", text: `オペレーター（${auth.user.name}）に切り替えました`, at: new Date().toISOString() },
  });
  return NextResponse.json({ ok: true, switchMs: Date.now() - started });
}
