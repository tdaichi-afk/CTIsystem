import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "./filters";
import { normalizePhone } from "./phone";
import { upsertCustomers } from "./customers";

/**
 * CallNexus とのリスト連携
 * CallNexus のアプローチリストで絞り込んだ企業が「CTIへ連携」で送られてくる。
 *   カテゴリー（初期値はクライアント名）とリスト名をつけたリストとして、未割り振りで登録する
 * ステータスや NG 設定での自動の除外はしない（CallNexus 側で絞り込んでから送る運用）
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

async function cnFetch<T>(path: string): Promise<T> {
  const base = process.env.CALLNEXUS_URL?.replace(/\/$/, "");
  const token = process.env.CALLNEXUS_SYNC_TOKEN;
  if (!base || !token) throw new Error("CALLNEXUS_URL と CALLNEXUS_SYNC_TOKEN が設定されていません");
  const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(`CallNexus ${res.status}: ${j.error ?? res.statusText}`);
  }
  return (await res.json()) as T;
}
export const cnGet = <T>(path: string) => cnFetch<T>(path);

export interface IncomingItem {
  callnexus_item_id: string;
  company_name: string;
  phone: string | null;
  address?: string | null;
  email?: string | null;
  list_source?: string | null;
  last_called_at?: string | null;
}
export interface IncomingList {
  export_id: string;
  name: string;
  category?: string | null;
  service?: string | null;
  items: IncomingItem[];
}

async function bumpLastCalled(db: SupabaseClient, rows: { customer_id: string; last_called_at: string | null }[]) {
  const bumps = rows.filter((r) => r.last_called_at);
  for (const part of chunk(bumps, 1000)) {
    const { error } = await db.rpc("bump_customer_last_called", { p_rows: part });
    if (error) throw new Error(error.message);
  }
}

/** 「CTIへ連携」で送られた企業をリストに登録する（同じ送信の続きは同じリストに追加） */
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
