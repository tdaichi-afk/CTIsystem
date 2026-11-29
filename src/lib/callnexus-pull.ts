import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "./filters";
import { normalizePhone } from "./phone";
import { upsertCustomers } from "./customers";

/**
 * 「CallNexus反映」ボタン: CallNexus のメンバー（オペレーター）とリストを取り込み、CTIsystem を最新にする。
 * - メンバー: CallNexus のオペレーター名に CTIsystem の名前をそろえる（架電結果を CallNexus へ送ったとき KPI に紐付くように）。
 *   CTIsystem にいない人はメールアドレスがあればオペレーターとして作成し、仮パスワードを返す
 * - リスト: CallNexus のアプローチリストを同じ名前で取り込み、架電対象（NG・アポ・NG除外以外）の企業を未割り振りで追加。
 *   架電対象でなくなった企業はリストから外す（割り振り済みで未発信なら発信キューを「除外」に）
 */

interface CnOperator {
  id: string;
  name: string;
  email: string | null;
}
interface CnList {
  id: string;
  name: string;
  service: string | null;
  item_count: number;
}
interface CnItem {
  id: string;
  status: string;
  excluded: boolean;
  last_called_at: string | null;
  list_source: string | null;
  company_name: string;
  phone: string | null;
  contact_name: string | null;
  address: string | null;
  email: string | null;
}

export interface PullResult {
  members: {
    renamed: { from: string; to: string }[];
    linked: number;
    created: { name: string; email: string; password: string }[];
    skipped: { name: string; reason: string }[];
  };
  lists: { name: string; created: boolean; total: number; added: number; removed: number; blocked: number; not_target: number }[];
}

const SKIP_STATUSES = new Set(["ng", "appointment"]);
const normName = (s: string) => s.normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();

async function cnGet<T>(path: string): Promise<T> {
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

async function pullMembers(db: SupabaseClient, operators: CnOperator[]): Promise<PullResult["members"]> {
  const out: PullResult["members"] = { renamed: [], linked: 0, created: [], skipped: [] };
  const { data: users, error } = await db.from("users").select("id,email,name,callnexus_operator_id");
  if (error) throw new Error(error.message);
  const list = (users ?? []) as { id: string; email: string; name: string; callnexus_operator_id: string | null }[];
  const used = new Set<string>();

  for (const op of operators) {
    const email = op.email?.trim().toLowerCase() || null;
    const match =
      list.find((u) => u.callnexus_operator_id === op.id) ??
      (email ? list.find((u) => !used.has(u.id) && u.email?.toLowerCase() === email) : undefined) ??
      list.find((u) => !used.has(u.id) && !u.callnexus_operator_id && normName(u.name) === normName(op.name));
    if (match) {
      used.add(match.id);
      const patch: Record<string, string> = {};
      if (match.name !== op.name) {
        patch.name = op.name;
        out.renamed.push({ from: match.name, to: op.name });
      }
      if (match.callnexus_operator_id !== op.id) {
        patch.callnexus_operator_id = op.id;
        out.linked++;
      }
      if (Object.keys(patch).length) {
        const { error: e } = await db.from("users").update(patch).eq("id", match.id);
        if (e) throw new Error(e.message);
      }
      continue;
    }
    if (!email) {
      out.skipped.push({ name: op.name, reason: "CallNexus にメールアドレスがないため作成できません" });
      continue;
    }
    const password = randomBytes(9).toString("base64url");
    const { data, error: ce } = await db.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name: op.name, role: "operator", max_channels: 1 },
    });
    if (ce || !data.user) {
      out.skipped.push({ name: op.name, reason: ce?.message ?? "アカウントを作成できませんでした" });
      continue;
    }
    await db.from("users").update({ name: op.name, callnexus_operator_id: op.id }).eq("id", data.user.id);
    out.created.push({ name: op.name, email, password });
  }
  return out;
}

async function pullList(db: SupabaseClient, cn: CnList): Promise<PullResult["lists"][number]> {
  // CTIsystem のリスト（CallNexus のリスト id で対応付け）
  const { data: existing, error } = await db.from("call_lists").select("id,name,callnexus_service").eq("callnexus_list_id", cn.id).maybeSingle();
  if (error) throw new Error(error.message);
  let listId = existing?.id as string | undefined;
  const created = !listId;
  if (!listId) {
    const { data, error: ie } = await db
      .from("call_lists")
      .insert({ name: cn.name, callnexus_list_id: cn.id, callnexus_service: cn.service })
      .select("id")
      .single();
    if (ie) throw new Error(ie.message);
    listId = data.id as string;
  } else {
    await db
      .from("call_lists")
      .update({ name: cn.name, ...(cn.service ? { callnexus_service: cn.service } : {}) })
      .eq("id", listId);
  }

  // CallNexus の企業を全件読む
  const items: CnItem[] = [];
  for (let after: string | null = null, first = true; first || after; first = false) {
    const page: { items: CnItem[]; next: string | null } = await cnGet(
      `/api/integrations/cti/lists/${cn.id}/items?limit=2000${after ? `&after=${after}` : ""}`,
    );
    items.push(...page.items);
    after = page.next;
  }

  const targets = new Map<string, { phone: string; company: string; contact: string; custom: Record<string, string>; last: string | null }>();
  let notTarget = 0;
  for (const it of items) {
    const phone = normalizePhone(it.phone ?? "");
    if (!phone || it.excluded || SKIP_STATUSES.has(it.status)) {
      notTarget++;
      continue;
    }
    const custom: Record<string, string> = {};
    if (it.address) custom["住所"] = it.address;
    if (it.email) custom["メールアドレス"] = it.email;
    if (it.list_source) custom["リスト元"] = it.list_source;
    const prev = targets.get(phone);
    targets.set(phone, {
      phone,
      company: it.company_name,
      contact: it.contact_name ?? "",
      custom,
      last: [prev?.last, it.last_called_at].filter(Boolean).sort().pop() ?? null,
    });
  }

  const customers = await upsertCustomers(db, [...targets.values()]);
  const keep = customers.filter((c) => !c.is_blacklisted);
  notTarget += customers.length - keep.length;

  // クーリング: CallNexus の最終架電日を反映
  const bumps = keep.map((c) => ({ customer_id: c.id, last_called_at: targets.get(c.phone_number)?.last ?? null })).filter((b) => b.last_called_at);
  for (const part of chunk(bumps, 1000)) {
    const { error: be } = await db.rpc("bump_customer_last_called", { p_rows: part });
    if (be) throw new Error(be.message);
  }

  // 新しい企業を未割り振りで追加（既にある企業はそのまま。割り振りは変えない）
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

  // 架電対象でなくなった企業を外す
  const { data: pruned, error: pe } = await db.rpc("prune_list_items", { p_list_id: listId, p_keep: keep.map((c) => c.id) });
  if (pe) throw new Error(pe.message);
  const p = ((pruned ?? []) as { removed: number; blocked: number }[])[0] ?? { removed: 0, blocked: 0 };

  await db.from("call_lists").update({ callnexus_pulled_at: new Date().toISOString() }).eq("id", listId);
  return { name: cn.name, created, total: keep.length, added, removed: p.removed, blocked: p.blocked, not_target: notTarget };
}

export async function pullFromCallNexus(db: SupabaseClient): Promise<PullResult> {
  const master = await cnGet<{ operators: CnOperator[]; lists: CnList[] }>("/api/integrations/cti/master");
  const members = await pullMembers(db, master.operators);
  const lists: PullResult["lists"] = [];
  for (const l of master.lists) {
    if (l.item_count === 0) continue;
    lists.push(await pullList(db, l));
  }
  return { members, lists };
}
