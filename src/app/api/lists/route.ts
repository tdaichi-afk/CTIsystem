import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { decodeCsvBuffer, mapCsvRow, parseCsv } from "@/lib/csv";
import { normalizePhone } from "@/lib/phone";
import { chunk } from "@/lib/filters";
import { upsertCustomers } from "@/lib/customers";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** リスト一括アップロード（管理者）: リスト名 + CSV → 顧客に名寄せ → リスト行（未割り振り）として登録 */
export async function POST(req: Request) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const form = await req.formData();
  const name = String(form.get("name") ?? "").trim();
  const category = String(form.get("category") ?? "").trim().slice(0, 100) || null;
  const file = form.get("file");
  if (!name) return NextResponse.json({ error: "リスト名を入力してください" }, { status: 400 });
  if (!(file instanceof File)) return NextResponse.json({ error: "CSVファイルを指定してください" }, { status: 400 });

  const rows = parseCsv(decodeCsvBuffer(await file.arrayBuffer()));
  let invalid = 0;
  const byPhone = new Map<string, { phone: string; company: string; contact: string; custom: Record<string, string> }>();
  for (const row of rows) {
    const m = mapCsvRow(row);
    const phone = normalizePhone(m.phone);
    if (!phone) {
      invalid++;
      continue;
    }
    if (!byPhone.has(phone)) byPhone.set(phone, { ...m, phone });
  }
  if (byPhone.size === 0) return NextResponse.json({ error: "有効な電話番号の行がありません（「電話番号」列が必要です）" }, { status: 400 });

  const db = getAdminSupabase();
  const { data: list, error } = await db.from("call_lists").insert({ name, category, created_by: auth.user.id }).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const customers = await upsertCustomers(db, [...byPhone.values()]);
  const order = new Map([...byPhone.keys()].map((p, i) => [p, i]));
  let blacklisted = 0;
  const items = [] as { list_id: string; customer_id: string; seq: number }[];
  for (const c of customers) {
    if (c.is_blacklisted) {
      blacklisted++;
      continue;
    }
    items.push({ list_id: list.id, customer_id: c.id, seq: order.get(c.phone_number) ?? 0 });
  }
  let inserted = 0;
  for (const part of chunk(items, 1000)) {
    const { data, error: e2 } = await db
      .from("call_list_items")
      .upsert(part, { onConflict: "list_id,customer_id", ignoreDuplicates: true })
      .select("id");
    if (e2) return NextResponse.json({ error: e2.message }, { status: 500 });
    inserted += data?.length ?? 0;
  }

  return NextResponse.json({
    list,
    totalRows: rows.length,
    invalid,
    duplicatesInFile: rows.length - invalid - byPhone.size,
    blacklisted,
    inserted,
  });
}
