import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const dtf = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(v: string | null | undefined): string {
  if (!v) return "—";
  return dtf.format(new Date(v));
}

/** 商談日時の表示（日時が読み取れなかったときは、話された内容を出す） */
export function formatAppointment(at: string | null | undefined, note: string | null | undefined): string {
  if (at) return note ? `${formatDateTime(at)}（${note}）` : formatDateTime(at);
  return note ?? "";
}

export function formatDuration(sec: number | null | undefined): string {
  const s = Math.max(0, Math.round(sec ?? 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function formatYen(v: number | string | null | undefined): string {
  const n = Number(v ?? 0);
  return `¥${Math.round(n).toLocaleString("ja-JP")}`;
}

/** 日本時間の当日 0:00 を ISO 文字列で返す */
export function startOfTodayJstIso(): string {
  const now = new Date();
  const jst = new Date(now.getTime() + 9 * 3600_000);
  jst.setUTCHours(0, 0, 0, 0);
  return new Date(jst.getTime() - 9 * 3600_000).toISOString();
}
