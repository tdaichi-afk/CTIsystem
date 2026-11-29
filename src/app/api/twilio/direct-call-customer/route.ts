import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { placeOutboundCall } from "@/lib/outbound";

export const dynamic = "force-dynamic";

/**
 * 顧客詳細からの1クリック個別発信。
 * - human_direct: 通話記録を作成し、ブラウザの Twilio Device から発信（client-outbound TwiML へ）
 * - ai_hybrid: サーバーから顧客へ発信し、AI スクリプトで会話開始（オペレーターは監視・切替）
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const body = (await req.json()) as { customerId?: string; mode?: "human_direct" | "ai_hybrid"; scriptId?: string };
  const mode = body.mode ?? "human_direct";
  if (!body.customerId) return NextResponse.json({ error: "customerId は必須です" }, { status: 400 });
  if (mode === "ai_hybrid" && !body.scriptId) return NextResponse.json({ error: "AI架電にはスクリプトの選択が必要です" }, { status: 400 });

  const db = getAdminSupabase();
  const { data: customer } = await db.from("customers").select("*").eq("id", body.customerId).maybeSingle();
  if (!customer) return NextResponse.json({ error: "顧客が見つかりません" }, { status: 404 });
  if (customer.is_blacklisted) return NextResponse.json({ error: "この顧客はブラックリストに登録されています" }, { status: 400 });

  const carrierMode = process.env.TWILIO_USE_BYOC === "true" ? "byoc_sip" : "twilio_pstn";
  const { data: rec, error } = await db
    .from("call_records")
    .insert({
      customer_id: customer.id,
      ai_mode: mode,
      script_id: mode === "ai_hybrid" ? body.scriptId : null,
      phone_number: customer.phone_number,
      company_name: customer.company_name,
      assigned_operator_id: auth.user.id,
      carrier_mode: carrierMode,
      handoff_status: mode === "human_direct" ? "direct_connected" : "not_triggered",
    })
    .select("id")
    .single();
  if (error || !rec) return NextResponse.json({ error: error?.message ?? "記録の作成に失敗しました" }, { status: 500 });

  if (mode === "human_direct") {
    await db.from("users").update({ status: "talking" }).eq("id", auth.user.id);
    return NextResponse.json({ recordId: rec.id, mode, via: "browser" });
  }

  try {
    const sid = await placeOutboundCall({
      recordId: rec.id,
      phone: customer.phone_number,
      aiMode: "ai_hybrid",
      carrierMode,
      ringTimeoutSec: 14,
    });
    await db.from("call_records").update({ twilio_call_sid: sid }).eq("id", rec.id);
    return NextResponse.json({ recordId: rec.id, mode, via: "server", callSid: sid });
  } catch (e) {
    await db
      .from("call_records")
      .update({ end_reason: "invalid_number", connection_status: "unconnected", ended_at: new Date().toISOString() })
      .eq("id", rec.id);
    return NextResponse.json({ error: `発信に失敗しました: ${e instanceof Error ? e.message : e}` }, { status: 502 });
  }
}
