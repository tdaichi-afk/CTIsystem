import { after, NextResponse } from "next/server";
import { saveAppointmentFromTranscript } from "@/lib/appointment";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { RESULT_STATUSES, STATUS_LABELS, type ResultStatus } from "@/lib/constants";

export const dynamic = "force-dynamic";

/** 終話後のステータス更新＆メモ保存（通話記録と顧客マスタの両方へ反映） */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const { id } = await ctx.params;
  const b = (await req.json()) as { resultStatus?: ResultStatus; memo?: string; nextCallAt?: string | null; callActive?: boolean };
  if (!b.resultStatus || !RESULT_STATUSES.includes(b.resultStatus)) {
    return NextResponse.json({ error: "ステータスを選択してください" }, { status: 400 });
  }
  const db = getAdminSupabase();
  const { data: rec } = await db.from("call_records").select("id,customer_id,started_at").eq("id", id).maybeSingle();
  if (!rec) return NextResponse.json({ error: "通話記録が見つかりません" }, { status: 404 });

  await db
    .from("call_records")
    .update({ result_status: b.resultStatus, operator_memo: b.memo ?? "", follow_up_status: "followed" })
    .eq("id", id);

  const { data: customer } = await db.from("customers").select("memo").eq("id", rec.customer_id).maybeSingle();
  const stamp = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const memoLine = b.memo?.trim() ? `[${stamp} ${auth.user.name}/${STATUS_LABELS[b.resultStatus]}] ${b.memo.trim()}` : "";
  await db
    .from("customers")
    .update({
      latest_status: b.resultStatus,
      next_call_scheduled_at: b.resultStatus === "callback" ? b.nextCallAt || null : null,
      ...(memoLine ? { memo: [memoLine, customer?.memo ?? ""].filter(Boolean).join("\n") } : {}),
    })
    .eq("id", rec.customer_id);

  // 終話後にアポにしたときは、商談日時を文字起こしから読み取る（通話中の登録は終話時の処理で行う）
  if (b.resultStatus === "appointment" && !b.callActive) after(() => saveAppointmentFromTranscript(db, id));

  // 通話中の登録ならステータスは通話終了時に戻す
  if (!b.callActive) await db.from("users").update({ status: "idle" }).eq("id", auth.user.id).eq("is_checked_in", true);
  return NextResponse.json({ ok: true });
}
