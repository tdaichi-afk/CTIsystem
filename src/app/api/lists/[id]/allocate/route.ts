import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { enqueueItems, ensureMemberTask, type TaskSettings } from "@/lib/lists";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  allocations: { userId: string; count: number }[];
  settings: TaskSettings;
}

/**
 * 自動割り振り（管理者）: 未割り振りの行だけを、指定件数ずつメンバーへ割り振る。
 * メンバーごとに「リスト名（メンバー名）」の1人用発信タスクを作成（既にあれば追加）し、発信キューに入れる。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const { id: listId } = await ctx.params;
  const b = (await req.json()) as Body;
  const allocations = (b.allocations ?? []).filter((a) => a.userId && Number(a.count) > 0);
  if (!allocations.length) return NextResponse.json({ error: "割り振る件数を入力してください" }, { status: 400 });
  if (b.settings?.aiMode === "ai_hybrid" && !b.settings.scriptId) {
    return NextResponse.json({ error: "AIハイブリッド架電ではスクリプトを選択してください" }, { status: 400 });
  }

  const db = getAdminSupabase();
  const { data: list } = await db.from("call_lists").select("id,name").eq("id", listId).maybeSingle();
  if (!list) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  const { data: users } = await db.from("users").select("id,name").in("id", allocations.map((a) => a.userId));
  const nameOf = new Map((users ?? []).map((u) => [u.id as string, u.name as string]));

  const results: { userId: string; name: string; assigned: number; taskId: string | null }[] = [];
  for (const a of allocations) {
    const name = nameOf.get(a.userId);
    if (!name) continue;
    const { data: ids, error } = await db.rpc("allocate_list_items", { p_list_id: listId, p_user_id: a.userId, p_count: Math.floor(Number(a.count)) });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const itemIds = (ids ?? []) as string[];
    if (!itemIds.length) {
      results.push({ userId: a.userId, name, assigned: 0, taskId: null });
      continue;
    }
    const task = await ensureMemberTask(db, list, { id: a.userId, name }, b.settings);
    await enqueueItems(db, task.id, itemIds);
    results.push({ userId: a.userId, name, assigned: itemIds.length, taskId: task.id });
  }
  const requested = allocations.reduce((s, a) => s + Math.floor(Number(a.count)), 0);
  const assigned = results.reduce((s, r) => s + r.assigned, 0);
  return NextResponse.json({ results, requested, assigned, shortage: requested - assigned });
}
