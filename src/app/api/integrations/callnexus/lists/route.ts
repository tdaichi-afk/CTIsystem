import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { callnexusAuthorized, receiveList, type IncomingItem, type IncomingList } from "@/lib/callnexus-lists";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : null);

/** CallNexus のアプローチリストの「CTIへ連携」から呼ばれる（CALLNEXUS_SYNC_TOKEN で認証） */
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
  }));
  const input: IncomingList = { export_id: b.export_id, name, category: str(b.category, 100) || null, service: str(b.service, 200) || null, items };
  try {
    return NextResponse.json(await receiveList(getAdminSupabase(), input));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
