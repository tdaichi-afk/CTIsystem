/**
 * 電話番号を「ハイフンなし・0始まり」に正規化する。
 * 不正な番号は null を返す。
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  // 全角数字→半角
  let s = String(input).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  s = s.replace(/[＋]/g, "+");
  s = s.replace(/[^\d+]/g, "");
  if (s.startsWith("+81")) s = "0" + s.slice(3);
  else if (s.startsWith("81") && s.length >= 11 && !s.startsWith("0")) s = "0" + s.slice(2);
  s = s.replace(/\+/g, "");
  // Excel で先頭0が落ちたケース（9〜10桁）
  if (!s.startsWith("0") && (s.length === 9 || s.length === 10)) s = "0" + s;
  if (!/^0\d{9,10}$/.test(s)) return null;
  return s;
}

/** 0始まり国内番号 → E.164 (+81...) */
export function toE164(phone: string): string {
  if (phone.startsWith("+")) return phone;
  return "+81" + phone.replace(/^0/, "");
}

/** E.164 → 0始まり */
export function fromE164(phone: string): string {
  return normalizePhone(phone) ?? phone;
}
