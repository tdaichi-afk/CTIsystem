import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { enqueueItems, ensureMemberTask } from "@/lib/lists";
import type { CallTask } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 割り振り変更（管理者）: fromUserId の未発信分を count 件、toUserId へ移す（toUserId が null なら未割り振りに戻す）。
 * 発信済みの分は通話履歴を残すため移動しない。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const { id: listId } = await ctx.params;
  const b = (await req.json()) as { fromUserId: string; toUserId: string | null; count: number };
  const count = Math.floor(Number(b.count));
  if (!b.fromUserId || count <= 0) return NextResponse.json({ error: "移動する件数を入力してください" }, { status: 400 });
  if (b.toUserId === b.fromUserId) return NextResponse.json({ error: "移動先が同じメンバーです" }, { status: 400 });

  const db = getAdminSupabase();
  const { data: list } = await db.from("call_lists").select("id,name").eq("id", listId).maybeSingle();
  if (!list) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });

  let toUser: { id: string; name: string } | null = null;
  if (b.toUserId) {
    const { data } = await db.from("users").select("id,name").eq("id", b.toUserId).maybeSingle();
    if (!data) return NextResponse.json({ error: "移動先のメンバーが見つかりません" }, { status: 404 });
    toUser = data as { id: string; name: string };
  }
  // 移動先に新しくタスクを作る場合は、移動元タスクの設定を引き継ぐ
  const { data: fromTask } = await db
    .from("call_tasks")
    .select("*")
    .eq("list_id", listId)
    .eq("owner_user_id", b.fromUserId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  const { data: ids, error } = await db.rpc("reassign_list_items", {
    p_list_id: listId,
    p_from: b.fromUserId,
    p_to: b.toUserId ?? null,
    p_count: count,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const itemIds = (ids ?? []) as string[];

  if (toUser && itemIds.length) {
    const settings: CallTask | { aiMode: "human_direct" } = (fromTask as CallTask | null) ?? { aiMode: "human_direct" };
    const task = await ensureMemberTask(db, list, toUser, settings);
    await enqueueItems(db, task.id, itemIds);
  }
  return NextResponse.json({ moved: itemIds.length });
}
