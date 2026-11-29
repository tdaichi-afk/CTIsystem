import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

interface TaskLike {
  call_mode: "individual" | "group";
  owner_user_id: string | null;
  operator_group_id: string | null;
}

/**
 * 顧客が応答した通話を受けるオペレーターを選ぶ。
 * - individual: タスク所有者（チェックイン中かつ idle）
 * - group/round_robin: 最も長く待機している idle メンバー1名（status を ringing に確保）
 * - group/ring_all: idle メンバー全員
 */
export async function pickOperatorsForCall(
  db: SupabaseClient,
  task: TaskLike | null,
  fallbackOperatorId: string | null,
): Promise<string[]> {
  if (!task) {
    if (!fallbackOperatorId) return [];
    return (await reserve(db, fallbackOperatorId)) ? [fallbackOperatorId] : [];
  }
  if (task.call_mode === "individual" || !task.operator_group_id) {
    const id = task.owner_user_id ?? fallbackOperatorId;
    if (!id) return [];
    return (await reserve(db, id)) ? [id] : [];
  }
  const { data: group } = await db.from("operator_groups").select("ring_mode").eq("id", task.operator_group_id).maybeSingle();
  const { data: members } = await db
    .from("operator_group_members")
    .select("user_id, users!inner(id,is_checked_in,status,expires_at)")
    .eq("group_id", task.operator_group_id);
  const now = Date.now();
  const idle = ((members ?? []) as unknown as { user_id: string; users: { is_checked_in: boolean; status: string; expires_at: string | null } }[])
    .filter((m) => m.users.is_checked_in && m.users.status === "idle" && (!m.users.expires_at || new Date(m.users.expires_at).getTime() > now))
    .map((m) => m.user_id);
  if (idle.length === 0) return [];
  if (group?.ring_mode === "ring_all") return idle;

  // ラウンドロビン: 直近の割当が最も古い人から順に確保を試みる
  const { data: recent } = await db
    .from("call_records")
    .select("assigned_operator_id, started_at")
    .in("assigned_operator_id", idle)
    .order("started_at", { ascending: false })
    .limit(500);
  const last = new Map<string, number>();
  for (const r of recent ?? []) {
    if (r.assigned_operator_id && !last.has(r.assigned_operator_id)) last.set(r.assigned_operator_id, new Date(r.started_at).getTime());
  }
  const ordered = [...idle].sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0));
  for (const id of ordered) {
    if (await reserve(db, id)) return [id];
  }
  return [];
}

/** idle のオペレーターを ringing に確保（競合時は false） */
async function reserve(db: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await db
    .from("users")
    .update({ status: "ringing" })
    .eq("id", userId)
    .eq("is_checked_in", true)
    .eq("status", "idle")
    .select("id");
  return (data?.length ?? 0) > 0;
}

export async function releaseRinging(db: SupabaseClient, userIds: string[]) {
  if (!userIds.length) return;
  await db.from("users").update({ status: "idle" }).in("id", userIds).eq("status", "ringing");
}
