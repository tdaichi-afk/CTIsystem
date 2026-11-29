import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface RecordFilters {
  from?: string; // YYYY-MM-DD (JST)
  to?: string; // YYYY-MM-DD (JST)
  aiMode?: string;
  resultStatus?: string;
  endReason?: string;
  operatorId?: string;
  taskId?: string;
  connection?: string;
  q?: string;
}

export interface CustomerFilters {
  statuses?: string[];
  q?: string;
  lastCalledFrom?: string;
  lastCalledTo?: string;
  taskId?: string;
  includeBlacklisted?: boolean;
}

export function jstDateStartIso(d: string): string {
  return new Date(`${d}T00:00:00+09:00`).toISOString();
}
export function jstDateEndIso(d: string): string {
  return new Date(new Date(`${d}T00:00:00+09:00`).getTime() + 86_400_000).toISOString();
}

export function recordFiltersFromSearchParams(sp: URLSearchParams): RecordFilters {
  const g = (k: string) => sp.get(k) || undefined;
  return {
    from: g("from"),
    to: g("to"),
    aiMode: g("aiMode"),
    resultStatus: g("resultStatus"),
    endReason: g("endReason"),
    operatorId: g("operatorId"),
    taskId: g("taskId"),
    connection: g("connection"),
    q: g("q"),
  };
}

function sanitizeLike(q: string): string {
  return q.replace(/[%,()*]/g, " ").trim();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyRecordFilters<T extends { gte: any; lt: any; eq: any; or: any; is: any }>(query: T, f: RecordFilters): T {
  let q = query;
  if (f.from) q = q.gte("started_at", jstDateStartIso(f.from));
  if (f.to) q = q.lt("started_at", jstDateEndIso(f.to));
  if (f.aiMode) q = q.eq("ai_mode", f.aiMode);
  if (f.resultStatus) q = f.resultStatus === "none" ? q.is("result_status", null) : q.eq("result_status", f.resultStatus);
  if (f.endReason) q = q.eq("end_reason", f.endReason);
  if (f.operatorId) q = q.eq("assigned_operator_id", f.operatorId);
  if (f.taskId) q = q.eq("task_id", f.taskId);
  if (f.connection) q = q.eq("connection_status", f.connection);
  if (f.q) {
    const s = sanitizeLike(f.q);
    if (s) q = q.or(`company_name.ilike.%${s}%,phone_number.ilike.%${s}%`);
  }
  return q;
}

/** 顧客絞り込み条件に合う顧客IDを全件取得 */
export async function findCustomerIds(db: SupabaseClient, f: CustomerFilters): Promise<string[]> {
  let taskCustomerIds: string[] | null = null;
  if (f.taskId) {
    const leadRows = await fetchAll<{ customer_id: string }>((from, to) =>
      db.from("task_leads").select("customer_id").eq("task_id", f.taskId!).range(from, to),
    );
    taskCustomerIds = leadRows.map((r) => r.customer_id);
    if (taskCustomerIds.length === 0) return [];
  }
  const rows = await fetchAll<{ id: string }>((from, to) => {
    let q = db.from("customers").select("id").order("created_at").range(from, to);
    if (!f.includeBlacklisted) q = q.eq("is_blacklisted", false);
    if (f.statuses && f.statuses.length) q = q.in("latest_status", f.statuses);
    if (f.lastCalledFrom) q = q.gte("last_called_at", jstDateStartIso(f.lastCalledFrom));
    if (f.lastCalledTo) q = q.lt("last_called_at", jstDateEndIso(f.lastCalledTo));
    if (f.q) {
      const s = sanitizeLike(f.q);
      if (s) q = q.or(`company_name.ilike.%${s}%,phone_number.ilike.%${s}%,contact_name.ilike.%${s}%`);
    }
    return q;
  });
  const ids = rows.map((r) => r.id);
  if (taskCustomerIds) {
    const set = new Set(taskCustomerIds);
    return ids.filter((id) => set.has(id));
  }
  return ids;
}

/** Supabase の 1000件制限を超えてページングで全件取得 */
export async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const rows = (data as T[]) ?? [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
