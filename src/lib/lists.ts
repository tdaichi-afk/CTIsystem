import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "./filters";
import type { CallTask } from "./types";

/** 割り振り時に新しく作るメンバー用タスクの設定 */
export interface TaskSettings {
  aiMode: "ai_hybrid" | "human_direct";
  scriptId?: string | null;
  enableLiveTranscription?: boolean;
  carrierMode?: "byoc_sip" | "twilio_pstn";
  ringTimeoutSec?: number;
  concurrentChannels?: number;
  callerIdNumber?: string | null;
}

/**
 * リスト × メンバーの発信タスクを取得（なければ作成）。
 * タスクは1人用（owner_user_id = メンバー）なので、そのメンバーの「発信タスク」にだけ表示される。
 */
export async function ensureMemberTask(
  db: SupabaseClient,
  list: { id: string; name: string },
  member: { id: string; name: string },
  settings: TaskSettings | CallTask,
): Promise<CallTask> {
  const { data: existing } = await db
    .from("call_tasks")
    .select("*")
    .eq("list_id", list.id)
    .eq("owner_user_id", member.id)
    .neq("status", "archived")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (existing) return existing as CallTask;

  const s =
    "ai_mode" in settings
      ? {
          ai_mode: settings.ai_mode,
          script_id: settings.script_id,
          enable_live_transcription: settings.enable_live_transcription,
          carrier_mode: settings.carrier_mode,
          ring_timeout_sec: settings.ring_timeout_sec,
          concurrent_channels: settings.concurrent_channels,
          caller_id_number: settings.caller_id_number,
        }
      : {
          ai_mode: settings.aiMode,
          script_id: settings.aiMode === "ai_hybrid" ? settings.scriptId ?? null : null,
          enable_live_transcription: settings.enableLiveTranscription ?? true,
          carrier_mode: settings.carrierMode ?? "twilio_pstn",
          ring_timeout_sec: settings.ringTimeoutSec ?? 14,
          concurrent_channels: settings.concurrentChannels ?? 1,
          caller_id_number: settings.callerIdNumber || null,
        };
  const { data, error } = await db
    .from("call_tasks")
    .insert({
      ...s,
      name: `${list.name}（${member.name}）`,
      call_mode: "individual",
      owner_user_id: member.id,
      operator_group_id: null,
      list_id: list.id,
      status: "paused",
    })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as CallTask;
}

/** 割り振ったリスト行をタスクの発信キュー（task_leads）に入れる */
export async function enqueueItems(db: SupabaseClient, taskId: string, itemIds: string[]): Promise<number> {
  let added = 0;
  for (const ids of chunk(itemIds, 1000)) {
    const { data, error } = await db.rpc("enqueue_list_items", { p_task_id: taskId, p_item_ids: ids });
    if (error) throw new Error(error.message);
    added += Number(data ?? 0);
  }
  return added;
}
