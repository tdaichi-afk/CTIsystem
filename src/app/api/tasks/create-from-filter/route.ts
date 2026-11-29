import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { applyRecordFilters, chunk, fetchAll, findCustomerIds, type CustomerFilters, type RecordFilters } from "@/lib/filters";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface Body {
  name: string;
  aiMode: "ai_hybrid" | "human_direct";
  scriptId?: string | null;
  customerIds?: string[];
  customerFilters?: CustomerFilters;
  recordFilters?: RecordFilters;
  enableLiveTranscription?: boolean;
  carrierMode?: "byoc_sip" | "twilio_pstn";
  ringTimeoutSec?: number;
  callMode?: "individual" | "group";
  operatorGroupId?: string | null;
  concurrentChannels?: number;
  callerIdNumber?: string | null;
}

/**
 * 顧客管理・過去通話からの再架電タスク一括生成。
 * customerIds（チェック選択）/ customerFilters（ステータス等の絞り込み）/ recordFilters（通話履歴の絞り込み）のいずれかで対象を指定。
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const b = (await req.json()) as Body;
  if (!b.name?.trim()) return NextResponse.json({ error: "タスク名は必須です" }, { status: 400 });
  if (b.aiMode === "ai_hybrid" && !b.scriptId) {
    return NextResponse.json({ error: "AIハイブリッド架電ではスクリプトの選択が必要です" }, { status: 400 });
  }
  const db = getAdminSupabase();

  let ids: string[] = [];
  if (b.customerIds?.length) {
    ids = b.customerIds;
  } else if (b.recordFilters) {
    const rows = await fetchAll<{ customer_id: string }>((from, to) =>
      applyRecordFilters(db.from("call_records").select("customer_id"), b.recordFilters!).range(from, to),
    );
    ids = [...new Set(rows.map((r) => r.customer_id))];
  } else if (b.customerFilters) {
    ids = await findCustomerIds(db, b.customerFilters);
  }
  if (ids.length === 0) return NextResponse.json({ error: "対象の顧客が0件です" }, { status: 400 });

  // ブラックリスト除外と最新情報の取得
  const customers: { id: string; phone_number: string; company_name: string; contact_name: string; custom_fields: Record<string, string> }[] = [];
  for (const part of chunk(ids, 500)) {
    const { data, error } = await db
      .from("customers")
      .select("id,phone_number,company_name,contact_name,custom_fields")
      .in("id", part)
      .eq("is_blacklisted", false);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    customers.push(...(data ?? []));
  }
  if (customers.length === 0) return NextResponse.json({ error: "対象の顧客が全てブラックリストです" }, { status: 400 });

  const { data: task, error: te } = await db
    .from("call_tasks")
    .insert({
      name: b.name.trim(),
      ai_mode: b.aiMode,
      script_id: b.aiMode === "ai_hybrid" ? b.scriptId : b.scriptId || null,
      enable_live_transcription: b.enableLiveTranscription ?? true,
      carrier_mode: b.carrierMode ?? "twilio_pstn",
      ring_timeout_sec: b.ringTimeoutSec ?? 14,
      call_mode: b.callMode ?? "individual",
      owner_user_id: auth.user.id,
      operator_group_id: b.callMode === "group" ? b.operatorGroupId : null,
      concurrent_channels: b.concurrentChannels ?? 3,
      caller_id_number: b.callerIdNumber || null,
      status: "paused",
    })
    .select("*")
    .single();
  if (te || !task) return NextResponse.json({ error: te?.message ?? "タスク作成に失敗しました" }, { status: 500 });

  for (const part of chunk(customers, 500)) {
    const { error } = await db.from("task_leads").insert(
      part.map((c) => ({
        task_id: task.id,
        customer_id: c.id,
        phone_number: c.phone_number,
        company_name: c.company_name,
        contact_name: c.contact_name,
        custom_fields: c.custom_fields ?? {},
      })),
    );
    if (error) return NextResponse.json({ error: error.message, taskId: task.id }, { status: 500 });
  }
  return NextResponse.json({ task, leadCount: customers.length, excluded: ids.length - customers.length });
}
