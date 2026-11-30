import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk, fetchAll } from "./filters";
import { toCsvWithBom } from "./csv";
import { formatAppointment } from "./utils";

/**
 * CallNexus（架電管理ツール）への架電結果の送信。
 * 終話した未送信の通話を CallNexus の「架電結果 CSV」と同じ列にして、CallNexus のリスト（= CTIsystem のリスト名）ごとに送る。
 * 送れた通話は call_records.callnexus_synced_at を記録し、二度と送らない（CallNexus 側は同じ行を二重に取り込むため）。
 */

const STATUS_TO_CALLNEXUS: Record<string, string> = {
  no_answer: "不在",
  absent: "担当者不在",
  send_materials: "資料送付",
  callback: "再架電",
  appointment: "アポ",
  ng: "NG",
};
const BATCH_ROWS = 5000;
const DIRECT_LIST_NAME = "CTIsystem 個別発信";

interface RecordRow {
  id: string;
  task_id: string | null;
  customer_id: string;
  phone_number: string;
  company_name: string;
  assigned_operator_id: string | null;
  connection_status: string;
  result_status: string | null;
  started_at: string;
  ai_summary: string | null;
  operator_memo: string | null;
  estimated_cost_jpy: number | null;
  appointment_at?: string | null;
  appointment_note?: string | null;
}

export interface SyncGroupResult {
  list: string;
  service: string | null;
  rows: number;
  sent: number;
  skipped_reason?: string;
  error?: string;
}
export interface SyncResult {
  sent: number;
  skipped: number;
  groups: SyncGroupResult[];
}

export function callnexusConfigured(): boolean {
  return !!process.env.CALLNEXUS_URL && !!process.env.CALLNEXUS_SYNC_TOKEN;
}

const jst = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 9 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

function statusOf(r: RecordRow): string {
  if (r.result_status && STATUS_TO_CALLNEXUS[r.result_status]) return STATUS_TO_CALLNEXUS[r.result_status];
  // 終話後のステータス登録がない通話: 未接続は「不在」、接続したものは「再架電」
  return r.connection_status === "connected" ? "再架電" : "不在";
}

const pick = (obj: Record<string, string> | null | undefined, keys: string[]) => {
  for (const k of keys) if (obj?.[k]) return String(obj[k]);
  return "";
};

async function post(listName: string, csv: string): Promise<void> {
  const url = `${process.env.CALLNEXUS_URL!.replace(/\/$/, "")}/api/integrations/cti/calls`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CALLNEXUS_SYNC_TOKEN}` },
    body: JSON.stringify({ list_name: listName, csv }),
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(`CallNexus ${res.status}: ${j.error ?? res.statusText}`);
  }
}

export async function syncToCallNexus(db: SupabaseClient, trigger: "cron" | "manual"): Promise<SyncResult> {
  const { data: run } = await db.from("callnexus_sync_runs").insert({ trigger }).select("id").single();
  const finish = async (patch: Record<string, unknown>) => {
    if (run) await db.from("callnexus_sync_runs").update({ ...patch, finished_at: new Date().toISOString() }).eq("id", run.id);
  };
  try {
    if (!callnexusConfigured()) throw new Error("CALLNEXUS_URL と CALLNEXUS_SYNC_TOKEN が設定されていません");

    const baseCols = "id,task_id,customer_id,phone_number,company_name,assigned_operator_id,connection_status,result_status,started_at,ai_summary,operator_memo,estimated_cost_jpy";
    const load = (cols: string) =>
      fetchAll<RecordRow>((from, to) =>
        db
          .from("call_records")
          .select(cols)
          .is("callnexus_synced_at", null)
          .not("ended_at", "is", null)
          .order("started_at", { ascending: true })
          .range(from, to),
      );
    // 商談日時の列は 0005 で追加。まだ無いときは列なしで送る
    const records = await load(`${baseCols},appointment_at,appointment_note`).catch((e: Error) => {
      if (/appointment_(at|note)/.test(e.message)) return load(baseCols);
      throw e;
    });
    if (!records.length) {
      await finish({ sent: 0, skipped: 0, detail: [] });
      return { sent: 0, skipped: 0, groups: [] };
    }

    const ids = <K extends keyof RecordRow>(k: K) => [...new Set(records.map((r) => r[k]).filter(Boolean) as string[])];
    const tasks = new Map<string, { name: string; list_id: string | null }>();
    for (const part of chunk(ids("task_id"), 200)) {
      const { data } = await db.from("call_tasks").select("id,name,list_id").in("id", part);
      for (const t of data ?? []) tasks.set(t.id, { name: t.name, list_id: t.list_id });
    }
    const listIds = [...new Set([...tasks.values()].map((t) => t.list_id).filter(Boolean) as string[])];
    const lists = new Map<string, { name: string; callnexus_service: string | null }>();
    for (const part of chunk(listIds, 200)) {
      const { data } = await db.from("call_lists").select("id,name,callnexus_service").in("id", part);
      for (const l of data ?? []) lists.set(l.id, { name: l.name, callnexus_service: l.callnexus_service });
    }
    const { data: users } = await db.from("users").select("id,name");
    const userName = new Map((users ?? []).map((u) => [u.id as string, u.name as string]));
    const customers = new Map<string, { company_name: string; contact_name: string; custom_fields: Record<string, string> }>();
    for (const part of chunk(ids("customer_id"), 200)) {
      const { data } = await db.from("customers").select("id,company_name,contact_name,custom_fields").in("id", part);
      for (const c of data ?? []) customers.set(c.id, c);
    }

    // CallNexus のリスト単位にまとめる（CTIsystem のリスト名 → タスク名 → 個別発信）
    const groups = new Map<string, { service: string | null; rows: RecordRow[] }>();
    const defaultService = process.env.CALLNEXUS_DEFAULT_SERVICE?.trim() || null;
    for (const r of records) {
      const task = r.task_id ? tasks.get(r.task_id) : undefined;
      const list = task?.list_id ? lists.get(task.list_id) : undefined;
      const name = list?.name ?? task?.name ?? DIRECT_LIST_NAME;
      const service = list?.callnexus_service?.trim() || defaultService;
      const key = `${name}\u0000${service ?? ""}`;
      if (!groups.has(key)) groups.set(key, { service, rows: [] });
      groups.get(key)!.rows.push(r);
    }

    // システム利用料 = 通話ごとの利用料金＝推定通話原価（CallNexus の KPI・報酬の差し引きに使われる）
    const headers = ["企業名", "リスト元", "サービス", "電話番号", "架電日", "ステータス", "担当者", "会話内容", "住所", "メールアドレス", "システム利用料"];
    const results: SyncGroupResult[] = [];
    let sent = 0;
    let skipped = 0;
    for (const [key, g] of groups) {
      const listName = key.split("\u0000")[0];
      const result: SyncGroupResult = { list: listName, service: g.service, rows: g.rows.length, sent: 0 };
      results.push(result);
      if (!g.service) {
        result.skipped_reason = "CallNexus のサービス名が未設定（リスト管理で設定してください）";
        skipped += g.rows.length;
        continue;
      }
      for (const part of chunk(g.rows, BATCH_ROWS)) {
        const rows = part.map((r) => {
          const c = customers.get(r.customer_id);
          const cf = c?.custom_fields ?? {};
          const company = r.company_name || c?.company_name || c?.contact_name || `（企業名なし）${r.phone_number}`;
          const appointment = formatAppointment(r.appointment_at, r.appointment_note);
          const conversation = [appointment ? `商談日時: ${appointment}` : "", r.ai_summary, r.operator_memo ? `メモ: ${r.operator_memo}` : ""].filter(Boolean).join("\n");
          return [
            company,
            pick(cf, ["リスト元", "リストソース"]) || listName,
            g.service,
            r.phone_number,
            jst(r.started_at),
            statusOf(r),
            r.assigned_operator_id ? userName.get(r.assigned_operator_id) ?? "" : "",
            conversation,
            pick(cf, ["住所", "所在地"]),
            pick(cf, ["メールアドレス", "メール", "email"]),
            r.estimated_cost_jpy == null ? "" : String(Math.round(Number(r.estimated_cost_jpy) * 100) / 100),
          ];
        });
        try {
          await post(listName, toCsvWithBom(headers, rows).slice(1));
        } catch (e) {
          result.error = e instanceof Error ? e.message : String(e);
          break;
        }
        const now = new Date().toISOString();
        for (const idPart of chunk(part.map((r) => r.id), 500)) {
          await db.from("call_records").update({ callnexus_synced_at: now }).in("id", idPart);
        }
        result.sent += part.length;
        sent += part.length;
      }
    }
    const errors = results.filter((r) => r.error).map((r) => `${r.list}: ${r.error}`);
    await finish({ sent, skipped, detail: results, error: errors.length ? errors.join(" / ") : null });
    return { sent, skipped, groups: results };
  } catch (e) {
    await finish({ error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
