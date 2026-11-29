import Papa from "papaparse";

/** UTF-8 / Shift_JIS の CSV バイト列を文字列にデコードする */
export function decodeCsvBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.replace(/^﻿/, "");
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

export function parseCsv(text: string): Record<string, string>[] {
  const res = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });
  return res.data;
}

const PHONE_KEYS = ["電話番号", "電話", "TEL", "tel", "phone", "phone_number", "Phone", "携帯", "携帯番号"];
const COMPANY_KEYS = ["会社名", "企業名", "法人名", "社名", "company", "company_name", "Company"];
const CONTACT_KEYS = ["担当者", "担当者名", "氏名", "名前", "contact", "contact_name", "name", "Name"];

function pick(row: Record<string, string>, keys: string[]): [string | undefined, string] {
  for (const k of keys) {
    if (k in row && row[k] != null && String(row[k]).trim() !== "") return [k, String(row[k]).trim()];
  }
  return [undefined, ""];
}

export interface MappedRow {
  phone: string;
  company: string;
  contact: string;
  custom: Record<string, string>;
}

export function mapCsvRow(row: Record<string, string>): MappedRow {
  const [pk, phone] = pick(row, PHONE_KEYS);
  const [ck, company] = pick(row, COMPANY_KEYS);
  const [nk, contact] = pick(row, CONTACT_KEYS);
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === pk || k === ck || k === nk || !k) continue;
    if (v != null && String(v).trim() !== "") custom[k] = String(v).trim();
  }
  return { phone, company, contact, custom };
}

function escapeCell(v: unknown): string {
  if (v == null) return "";
  const s = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** UTF-8 BOM付き CSV を生成 */
export function toCsvWithBom(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCell).join(",")];
  for (const r of rows) lines.push(r.map(escapeCell).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}
