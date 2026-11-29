import { db } from "./supabase.js";
import { env } from "./env.js";
import { appUrl, buildDialTo, twilioClient } from "./twilio.js";

interface CallTask {
  id: string;
  name: string;
  ai_mode: "ai_hybrid" | "human_direct";
  script_id: string | null;
  caller_id_number: string | null;
  carrier_mode: "byoc_sip" | "twilio_pstn";
  ring_timeout_sec: number;
  call_mode: "individual" | "group";
  owner_user_id: string | null;
  operator_group_id: string | null;
  concurrent_channels: number;
  status: string;
  start_at: string | null;
  end_at: string | null;
}

interface Operator {
  id: string;
  is_checked_in: boolean;
  status: "idle" | "ringing" | "talking" | "offline";
  max_channels: number;
  expires_at: string | null;
}

interface Lead {
  id: string;
  task_id: string;
  customer_id: string;
  phone_number: string;
  company_name: string;
}

/** 発信中とみなす最大経過時間（これを超えた未終了レコードは異常終了として掃除） */
const STALE_MS = 30 * 60 * 1000;

let running = false;
const pausedNotice = new Map<string, number>();

/** タスクを担当するオペレーター（個別=所有者、グループ=メンバー）でチェックイン中かつ有効な人 */
async function getTaskOperators(task: CallTask): Promise<Operator[]> {
  let ids: string[] = [];
  if (task.call_mode === "group" && task.operator_group_id) {
    const { data } = await db.from("operator_group_members").select("user_id").eq("group_id", task.operator_group_id);
    ids = (data ?? []).map((r) => r.user_id);
  } else if (task.owner_user_id) {
    ids = [task.owner_user_id];
  }
  if (ids.length === 0) return [];
  const { data } = await db
    .from("users")
    .select("id,is_checked_in,status,max_channels,expires_at")
    .in("id", ids)
    .eq("is_checked_in", true);
  const now = Date.now();
  return ((data ?? []) as Operator[]).filter((u) => !u.expires_at || new Date(u.expires_at).getTime() > now);
}

async function countActiveCalls(taskId: string): Promise<number> {
  const since = new Date(Date.now() - STALE_MS).toISOString();
  const { count } = await db
    .from("call_records")
    .select("id", { count: "exact", head: true })
    .eq("task_id", taskId)
    .is("ended_at", null)
    .gte("started_at", since);
  return count ?? 0;
}

async function placeCall(task: CallTask, lead: Lead, operatorId: string | null) {
  const { data: customer } = await db.from("customers").select("is_blacklisted").eq("id", lead.customer_id).maybeSingle();
  if (customer?.is_blacklisted) {
    await db.from("task_leads").update({ call_status: "blacklisted" }).eq("id", lead.id);
    return;
  }
  const { data: rec, error } = await db
    .from("call_records")
    .insert({
      task_id: task.id,
      lead_id: lead.id,
      customer_id: lead.customer_id,
      script_id: task.ai_mode === "ai_hybrid" ? task.script_id : null,
      ai_mode: task.ai_mode,
      phone_number: lead.phone_number,
      company_name: lead.company_name,
      carrier_mode: task.carrier_mode,
      assigned_operator_id: task.call_mode === "individual" ? operatorId : null,
    })
    .select("id")
    .single();
  if (error || !rec) {
    console.error("[dialer] record insert failed", error?.message);
    await db.from("task_leads").update({ call_status: "pending" }).eq("id", lead.id);
    return;
  }

  // ai_hybrid → /api/twilio/voice（Media Streams で AI 分岐）
  // human_direct → /api/twilio/direct-connect（応答と同時にオペレーターへ <Dial><Client>）
  const path = task.ai_mode === "human_direct" ? "/api/twilio/direct-connect" : "/api/twilio/voice";
  const target = buildDialTo(lead.phone_number, task.carrier_mode);
  try {
    const call = await twilioClient.calls.create({
      to: target.to,
      from: task.caller_id_number || env.twilioNumber,
      ...(target.byoc ? { byoc: target.byoc } : {}),
      url: appUrl(`${path}?recordId=${rec.id}`),
      method: "POST",
      timeout: task.ring_timeout_sec || 14,
      statusCallback: appUrl(`/api/twilio/status?recordId=${rec.id}`),
      statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      statusCallbackMethod: "POST",
      record: true,
      recordingChannels: "dual",
      recordingStatusCallback: appUrl(`/api/twilio/recording?recordId=${rec.id}`),
      recordingStatusCallbackEvent: ["completed"],
      machineDetection: "Enable",
      asyncAmd: "true",
      asyncAmdStatusCallback: appUrl(`/api/twilio/amd?recordId=${rec.id}`),
      asyncAmdStatusCallbackMethod: "POST",
    });
    await db.from("call_records").update({ twilio_call_sid: call.sid }).eq("id", rec.id);
    console.log(`[dialer] task=${task.name} → ${lead.phone_number} (${task.ai_mode}) sid=${call.sid}`);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[dialer] call failed ${lead.phone_number}: ${message}`);
    const now = new Date().toISOString();
    await db
      .from("call_records")
      .update({ ended_at: now, connection_status: "unconnected", end_reason: "invalid_number", result_status: "no_answer" })
      .eq("id", rec.id);
    await db.from("task_leads").update({ call_status: "unconnected" }).eq("id", lead.id);
    await db.rpc("sync_customer_after_call", { p_customer_id: lead.customer_id, p_status: "no_answer", p_called_at: now });
  }
}

async function processTask(task: CallTask) {
  const now = Date.now();
  if (task.start_at && new Date(task.start_at).getTime() > now) return;
  if (task.end_at && new Date(task.end_at).getTime() < now) {
    await db.from("call_tasks").update({ status: "paused" }).eq("id", task.id);
    console.log(`[dialer] task=${task.name} 終了日時を過ぎたため一時停止`);
    return;
  }

  const operators = await getTaskOperators(task);
  if (operators.length === 0) return; // チェックイン中のオペレーターがいない

  const active = await countActiveCalls(task.id);
  let slots = task.concurrent_channels - active;

  if (task.ai_mode === "human_direct") {
    // 人間直接: 空き（idle）オペレーターがいなければ新規発信を自動停止
    const idle = operators.filter((o) => o.status === "idle");
    if (idle.length === 0) {
      const last = pausedNotice.get(task.id) ?? 0;
      if (now - last > 60_000) {
        console.log(`[dialer] task=${task.name} 空きオペレーターなし → 新規発信を一時停止中`);
        pausedNotice.set(task.id, now);
      }
      return;
    }
    const capacity = idle.reduce((sum, o) => sum + Math.max(1, o.max_channels), 0);
    slots = Math.min(slots, capacity - active);
  }
  if (slots <= 0) return;

  const { data: leads, error } = await db.rpc("claim_task_leads", { p_task_id: task.id, p_limit: slots });
  if (error) {
    console.error("[dialer] claim failed", error.message);
    return;
  }
  const ownerId = task.call_mode === "individual" ? task.owner_user_id : null;
  await Promise.all(((leads ?? []) as Lead[]).map((l) => placeCall(task, l, ownerId)));
}

/** 異常に長く未終了のままのレコード・リードを掃除 */
async function cleanupStale() {
  const before = new Date(Date.now() - STALE_MS).toISOString();
  const { data } = await db
    .from("call_records")
    .select("id, lead_id")
    .is("ended_at", null)
    .lt("started_at", before)
    .limit(100);
  for (const r of data ?? []) {
    await db.from("call_records").update({ ended_at: new Date().toISOString() }).eq("id", r.id);
    if (r.lead_id) await db.from("task_leads").update({ call_status: "unconnected" }).eq("id", r.lead_id).eq("call_status", "calling");
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const { data: tasks, error } = await db.from("call_tasks").select("*").eq("status", "running");
    if (error) throw new Error(error.message);
    for (const t of (tasks ?? []) as CallTask[]) {
      try {
        await processTask(t);
      } catch (e) {
        console.error(`[dialer] task ${t.id} error`, e);
      }
    }
  } catch (e) {
    console.error("[dialer] tick error", e);
  } finally {
    running = false;
  }
}

export function startDialer() {
  console.log(`[dialer] started (interval ${env.dialerIntervalMs}ms)`);
  setInterval(() => void tick(), env.dialerIntervalMs);
  setInterval(() => void cleanupStale(), 60_000);
  void tick();
}
