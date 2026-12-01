import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "./filters";
import { normalizePhone } from "./phone";
import { upsertCustomers } from "./customers";

/**
 * CallNexus とのリスト連携
 * CallNexus のアプローチリストで絞り込んだ企業が「CallSyncへ連携」で送られてくる。
 *   カテゴリー（初期値はクライアント名）とリスト名をつけたリストとして、未割り振りで登録する
 * ステータスや NG 設定での自動の除外はしない（CallNexus 側で絞り込んでから送る運用）
 * CallSync から CallNexus のデータを読みに行くことはしない（受け取るだけ。返すのは架電結果の送信のみ）
 */

/** CallNexus からの呼び出しの認証（CALLNEXUS_SYNC_TOKEN の Bearer。CallNexus 側の CTI_SYNC_TOKEN と同じ値） */
export function callnexusAuthorized(req: Request): boolean {
  const token = process.env.CALLNEXUS_SYNC_TOKEN;
  const got = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!token || token.length < 32 || !got) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface IncomingItem {
  callnexus_item_id: string;
  company_name: string;
  phone: string | null;
  address?: string | null;
  email?: string | null;
  list_source?: string | null;
  last_called_at?: string | null;
  /** CallNexus 側のリスト名・企業情報・架電状況など（顧客詳細のカスタム項目に保存） */
  callnexus_list_name?: string | null;
  corporate_number?: string | null;
  capital?: string | null;
  city?: string | null;
  area_rank?: string | null;
  status_label?: string | null;
  ng_reason?: string | null;
  attempt_count?: number | null;
  operator?: string | null;
  attempts?: IncomingAttempt[];
  conversation?: string | null;
  ai_temperature?: string | null;
  ai_needs?: string | null;
  ai_reason?: string | null;
  extracted_at?: string | null;
}
export interface IncomingAttempt {
  called_at: string | null;
  status: string | null;
  ng_reason: string | null;
  operator: string | null;
}
export interface IncomingList {
  export_id: string;
  name: string;
  category?: string | null;
  service?: string | null;
  items: IncomingItem[];
}

/** ISO 日時を日本時間の「2026/10/19 14:20」形式に（読めなければそのまま） */
function fmtJst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

async function bumpLastCalled(db: SupabaseClient, rows: { customer_id: string; last_called_at: string | null }[]) {
  const bumps = rows.filter((r) => r.last_called_at);
  for (const part of chunk(bumps, 1000)) {
    const { error } = await db.rpc("bump_customer_last_called", { p_rows: part });
    if (error) throw new Error(error.message);
  }
}

/** 「CallSyncへ連携」で送られた企業をリストに登録する（同じ送信の続きは同じリストに追加） */
export async function receiveList(db: SupabaseClient, input: IncomingList) {
  const { data: existing, error } = await db.from("call_lists").select("id").eq("callnexus_export_id", input.export_id).maybeSingle();
  if (error) throw new Error(error.message);
  let listId = existing?.id as string | undefined;
  if (!listId) {
    const { data, error: ie } = await db
      .from("call_lists")
      .insert({
        name: input.name,
        category: input.category || null,
        callnexus_service: input.service || null,
        callnexus_export_id: input.export_id,
      })
      .select("id")
      .single();
    if (ie) throw new Error(ie.message);
    listId = data.id as string;
  }

  let invalid = 0;
  const targets = new Map<string, { phone: string; company: string; contact: string; custom: Record<string, string>; last: string | null }>();
  for (const it of input.items) {
    const phone = normalizePhone(it.phone ?? "");
    if (!phone) {
      invalid++;
      continue;
    }
    if (targets.has(phone)) continue;
    const custom: Record<string, string> = {};
    if (it.address) custom["住所"] = it.address;
    if (it.email) custom["メールアドレス"] = it.email;
    if (it.list_source) custom["リスト元"] = it.list_source;
    const put = (k: string, v: string | number | null | undefined) => {
      if (v !== null && v !== undefined && String(v).trim() !== "") custom[k] = String(v);
    };
    put("サービス", input.service);
    put("CallNexusリスト名", it.callnexus_list_name);
    put("法人番号", it.corporate_number);
    put("資本金", it.capital);
    put("市区町村", it.city);
    put("エリアランク", it.area_rank);
    put("CallNexus最新ステータス", it.status_label);
    put("NG理由", it.ng_reason);
    put("架電回数", it.attempt_count);
    put("担当者（CallNexus）", it.operator);
    put("最終架電日時", it.last_called_at ? fmtJst(it.last_called_at) : null);
    if (it.attempts?.length) {
      put(
        "架電履歴",
        it.attempts
          .map((a, i) => [`${i + 1}回目`, a.called_at ? fmtJst(a.called_at) : "", a.status ?? "", a.ng_reason ? `（${a.ng_reason}）` : "", a.operator ? `担当: ${a.operator}` : ""].filter(Boolean).join(" "))
          .join("\n"),
      );
    }
    put("会話内容", it.conversation);
    put("温度感", it.ai_temperature);
    put("他ニーズ", it.ai_needs);
    put("AI判定理由", it.ai_reason);
    put("リスト抽出日時", it.extracted_at ? fmtJst(it.extracted_at) : null);
    targets.set(phone, { phone, company: it.company_name, contact: "", custom, last: it.last_called_at ?? null });
  }

  const customers = await upsertCustomers(db, [...targets.values()]);
  const keep = customers.filter((c) => !c.is_blacklisted);
  await bumpLastCalled(db, keep.map((c) => ({ customer_id: c.id, last_called_at: targets.get(c.phone_number)?.last ?? null })));

  const { data: maxRow } = await db.from("call_list_items").select("seq").eq("list_id", listId).order("seq", { ascending: false }).limit(1).maybeSingle();
  let seq = ((maxRow?.seq as number | undefined) ?? 0) + 1;
  let added = 0;
  for (const part of chunk(keep, 1000)) {
    const { data, error: ue } = await db
      .from("call_list_items")
      .upsert(
        part.map((c) => ({ list_id: listId, customer_id: c.id, seq: seq++ })),
        { onConflict: "list_id,customer_id", ignoreDuplicates: true },
      )
      .select("id");
    if (ue) throw new Error(ue.message);
    added += data?.length ?? 0;
  }
  return { list_id: listId, added, blacklisted: customers.length - keep.length, invalid };
}
