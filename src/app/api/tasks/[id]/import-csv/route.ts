import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { decodeCsvBuffer, mapCsvRow, parseCsv } from "@/lib/csv";
import { normalizePhone } from "@/lib/phone";
import { chunk } from "@/lib/filters";
import { upsertCustomers } from "@/lib/customers";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** CSV 取込: 電話番号正規化 → customers へ名寄せ Upsert → ブラックリスト除外 → task_leads 登録 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const { id: taskId } = await ctx.params;
  const db = getAdminSupabase();

  const { data: task } = await db.from("call_tasks").select("id").eq("id", taskId).maybeSingle();
  if (!task) return NextResponse.json({ error: "タスクが見つかりません" }, { status: 404 });

  const form = await req.formData();
  const file = form.get("file");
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
    byPhone.set(phone, { ...m, phone });
  }
  const duplicatesInFile = rows.length - invalid - byPhone.size;
  const customers = await upsertCustomers(db, [...byPhone.values()]);

  let blacklisted = 0;
  const leads = [] as Record<string, unknown>[];
  for (const c of customers) {
    if (c.is_blacklisted) {
      blacklisted++;
      continue;
    }
    const src = byPhone.get(c.phone_number)!;
    leads.push({
      task_id: taskId,
      customer_id: c.id,
      phone_number: c.phone_number,
      company_name: src.company || c.company_name,
      contact_name: src.contact || c.contact_name,
      custom_fields: { ...(c.custom_fields ?? {}), ...src.custom },
    });
  }
  let inserted = 0;
  for (const part of chunk(leads, 500)) {
    const { data, error } = await db
      .from("task_leads")
      .upsert(part, { onConflict: "task_id,customer_id", ignoreDuplicates: true })
      .select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    inserted += data?.length ?? 0;
  }

  return NextResponse.json({
    totalRows: rows.length,
    invalid,
    duplicatesInFile,
    blacklisted,
    alreadyInTask: leads.length - inserted,
    inserted,
  });
}
