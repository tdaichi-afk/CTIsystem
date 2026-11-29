import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { decodeCsvBuffer, mapCsvRow, parseCsv } from "@/lib/csv";
import { normalizePhone } from "@/lib/phone";
import { upsertCustomers } from "@/lib/customers";
import { chunk } from "@/lib/filters";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** ブラックリスト CSV 一括登録（電話番号列。ヘッダなし1列でも可） */
export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "CSVファイルを指定してください" }, { status: 400 });
  const text = decodeCsvBuffer(await file.arrayBuffer());

  let rows = parseCsv(text).map(mapCsvRow);
  if (rows.every((r) => !normalizePhone(r.phone))) {
    // ヘッダなし: 各行の先頭セルを電話番号とみなす
    rows = text.split(/\r?\n/).map((l) => ({ phone: l.split(",")[0]?.replace(/"/g, "") ?? "", company: "", contact: "", custom: {} }));
  }
  const map = new Map<string, { phone: string; company: string; contact: string; custom: Record<string, string> }>();
  let invalid = 0;
  for (const r of rows) {
    const p = normalizePhone(r.phone);
    if (!p) {
      if (r.phone.trim()) invalid++;
      continue;
    }
    map.set(p, { ...r, phone: p });
  }
  const db = getAdminSupabase();
  const customers = await upsertCustomers(db, [...map.values()], { is_blacklisted: true });
  // 待機中のリードからも除外
  for (const part of chunk(customers.map((c) => c.id), 500)) {
    await db.from("task_leads").update({ call_status: "blacklisted" }).in("customer_id", part).eq("call_status", "pending");
  }
  return NextResponse.json({ registered: customers.length, invalid });
}
