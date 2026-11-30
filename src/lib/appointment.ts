import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractAppointment } from "./claude";

/**
 * アポになった通話の商談日時を、文字起こしから読み取って保存する。
 * すでに入っているときは何もしない。列がまだ無い（0005 未実行）ときも何もしない。
 */
export async function saveAppointmentFromTranscript(db: SupabaseClient, recordId: string): Promise<void> {
  const { data, error } = await db
    .from("call_records")
    .select("result_status, started_at, transcript_full, appointment_at, appointment_note")
    .eq("id", recordId)
    .maybeSingle();
  if (error || !data) return; // 42703（列なし）もここで止まる
  if (data.result_status !== "appointment" || data.appointment_at || data.appointment_note) return;
  const r = await extractAppointment(data.transcript_full ?? [], data.started_at);
  if (!r) return;
  await db.from("call_records").update({ appointment_at: r.at, appointment_note: r.note || null }).eq("id", recordId);
}
