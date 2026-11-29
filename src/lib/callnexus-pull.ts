import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cnGet } from "./callnexus-lists";

/**
 * 「CallNexus反映」ボタン: CTIsystem のメンバーを CallNexus にそろえる。
 * CallNexus のオペレーター名に CTIsystem の名前をそろえる（架電結果を CallNexus へ送ったとき KPI に紐付くように）。
 * CTIsystem にいない人はメールアドレスがあればオペレーターとして作成し、仮パスワードを返す
 * リストは CallNexus のアプローチリストの「CTIへ連携」で送られてくる（/api/integrations/callnexus/lists）
 */

interface CnOperator {
  id: string;
  name: string;
  email: string | null;
}
export interface PullResult {
  members: {
    renamed: { from: string; to: string }[];
    linked: number;
    created: { name: string; email: string; password: string }[];
    skipped: { name: string; reason: string }[];
  };
}

const normName = (s: string) => s.normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();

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

export async function pullFromCallNexus(db: SupabaseClient): Promise<PullResult> {
  const master = await cnGet<{ operators: CnOperator[] }>("/api/integrations/cti/master");
  const members = await pullMembers(db, master.operators);
  return { members };
}
