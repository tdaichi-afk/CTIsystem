import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunk } from "./filters";
import type { Customer } from "./types";

/**
 * 電話番号単位で customers に名寄せ Upsert する。
 * 既存顧客の会社名・担当者は、新しい値が空でなければ上書き、custom_fields はマージ。
 */
export async function upsertCustomers(
  db: SupabaseClient,
  items: { phone: string; company: string; contact: string; custom: Record<string, string> }[],
  extra: Partial<Pick<Customer, "is_blacklisted">> = {},
): Promise<Customer[]> {
  const out: Customer[] = [];
  for (const part of chunk(items, 500)) {
    const phones = part.map((p) => p.phone);
    const { data: existing, error } = await db.from("customers").select("*").in("phone_number", phones);
    if (error) throw new Error(error.message);
    const map = new Map((existing as Customer[]).map((c) => [c.phone_number, c]));
    const rows = part.map((p) => {
      const ex = map.get(p.phone);
      return {
        phone_number: p.phone,
        company_name: p.company || ex?.company_name || "",
        contact_name: p.contact || ex?.contact_name || "",
        custom_fields: { ...(ex?.custom_fields ?? {}), ...p.custom },
        ...(extra.is_blacklisted !== undefined ? { is_blacklisted: extra.is_blacklisted } : {}),
      };
    });
    const { data, error: e2 } = await db.from("customers").upsert(rows, { onConflict: "phone_number" }).select("*");
    if (e2) throw new Error(e2.message);
    out.push(...((data as Customer[]) ?? []));
  }
  return out;
}
