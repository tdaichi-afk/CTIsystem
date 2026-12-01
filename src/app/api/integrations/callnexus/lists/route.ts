import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { callnexusAuthorized, receiveList, type IncomingAttempt, type IncomingItem, type IncomingList } from "@/lib/callnexus-lists";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : null);
const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1000 ? v : null);
const attempts = (v: unknown): IncomingAttempt[] =>
  Array.isArray(v)
    ? v.slice(0, 30).map((a: Record<string, unknown>) => ({
        called_at: str(a?.called_at, 40),
        status: str(a?.status, 50),
        ng_reason: str(a?.ng_reason, 200),
        operator: str(a?.operator, 100),
      }))
    : [];

/** CallNexus のアプローチリストの「CallSyncへ連携」から呼ばれる（CALLNEXUS_SYNC_TOKEN で認証） */
export async function POST(req: Request) {
  if (!callnexusAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const name = str(b?.name, 100);
  if (!b || typeof b.export_id !== "string" || !UUID.test(b.export_id) || !name || !Array.isArray(b.items) || b.items.length > 5000) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const items: IncomingItem[] = (b.items as Record<string, unknown>[]).map((it) => ({
    callnexus_item_id: str(it?.callnexus_item_id, 64) ?? "",
    company_name: str(it?.company_name, 300) ?? "",
    phone: str(it?.phone, 40),
    address: str(it?.address, 500),
    email: str(it?.email, 300),
    list_source: str(it?.list_source, 200),
    last_called_at: str(it?.last_called_at, 40),
    callnexus_list_name: str(it?.callnexus_list_name, 200),
    corporate_number: str(it?.corporate_number, 20),
    capital: str(it?.capital, 50),
    city: str(it?.city, 100),
    area_rank: str(it?.area_rank, 20),
    status_label: str(it?.status_label, 50),
    ng_reason: str(it?.ng_reason, 200),
    attempt_count: int(it?.attempt_count),
    operator: str(it?.operator, 100),
    attempts: attempts(it?.attempts),
    conversation: str(it?.conversation, 5000),
    ai_temperature: str(it?.ai_temperature, 50),
    ai_needs: str(it?.ai_needs, 1000),
    ai_reason: str(it?.ai_reason, 1000),
    extracted_at: str(it?.extracted_at, 40),
  }));
  const input: IncomingList = { export_id: b.export_id, name, category: str(b.category, 100) || null, service: str(b.service, 200) || null, items };
  try {
    return NextResponse.json(await receiveList(getAdminSupabase(), input));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
