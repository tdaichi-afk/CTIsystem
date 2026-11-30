import "server-only";
import twilio from "twilio";
import { toE164 } from "./phone";

let client: ReturnType<typeof twilio> | null = null;

export function getTwilio() {
  if (!client) client = twilio(process.env.TWILIO_ACCOUNT_SID!, process.env.TWILIO_AUTH_TOKEN!);
  return client;
}

export const VoiceResponse = twilio.twiml.VoiceResponse;

export function appUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  return base + path;
}

/** Twilio Webhook のフォームパラメータを取得し、署名を検証する */
export async function readTwilioForm(req: Request): Promise<{ params: Record<string, string>; valid: boolean }> {
  const form = await req.formData();
  const params: Record<string, string> = {};
  form.forEach((v, k) => {
    params[k] = String(v);
  });
  if (process.env.TWILIO_VALIDATE_SIGNATURE === "false") return { params, valid: true };
  const signature = req.headers.get("x-twilio-signature") || "";
  const u = new URL(req.url);
  const url = appUrl(u.pathname + u.search);
  const valid = twilio.validateRequest(process.env.TWILIO_AUTH_TOKEN!, signature, url, params);
  return { params, valid };
}

export function twimlResponse(xml: string): Response {
  return new Response(xml, { headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

export function forbidden(): Response {
  return new Response("Invalid Twilio signature", { status: 403 });
}

/** 回線モードに応じた発信先（BYOC SIP or PSTN） */
export function buildDialTo(phone: string, carrierMode: string | null | undefined): { to: string; byoc?: string; isSip: boolean } {
  if (carrierMode === "byoc_sip" && process.env.TWILIO_USE_BYOC === "true") {
    return {
      to: `sip:${phone}@${process.env.TWILIO_BYOC_SIP_DOMAIN}`,
      byoc: process.env.TWILIO_BYOC_TRUNK_SID,
      isSip: true,
    };
  }
  return { to: toE164(phone), isSip: false };
}

/** 推定原価（円） */
export function estimateCostJpy(opts: { durationSec: number; carrierMode: string | null; aiMode: string; aiSec?: number }): number {
  const perMinCarrier =
    opts.carrierMode === "byoc_sip" && process.env.TWILIO_USE_BYOC === "true"
      ? Number(process.env.COST_PER_MIN_BYOC_SIP ?? 5)
      : Number(process.env.COST_PER_MIN_TWILIO_PSTN ?? 15);
  const perMinAi = Number(process.env.COST_PER_MIN_AI ?? 6);
  const billedMin = Math.ceil(Math.max(0, opts.durationSec) / 60);
  let cost = billedMin * perMinCarrier;
  if (opts.aiMode === "ai_hybrid") cost += Math.ceil((opts.aiSec ?? opts.durationSec) / 60) * perMinAi;
  return Math.round(cost * 100) / 100;
}

/** 文字起こし用 <Start><Stream>（一方向・双方トラック）をTwiMLに追加 */
export function addMonitorStream(
  vr: InstanceType<typeof VoiceResponse>,
  recordId: string,
  inboundRole: "customer" | "operator" = "customer",
) {
  const wsUrl = process.env.MEDIA_STREAM_WS_URL;
  if (!wsUrl) return;
  const start = vr.start();
  const stream = start.stream({ url: wsUrl, track: "both_tracks", name: `monitor-${recordId}` });
  stream.parameter({ name: "recordId", value: recordId });
  stream.parameter({ name: "mode", value: "monitor" });
  // inbound トラック（Twilio が受ける音声）の話者。顧客への発信なら顧客、ブラウザ発信ならオペレーター
  stream.parameter({ name: "inboundRole", value: inboundRole });
}

/** <Dial><Client> を TwiML に追加（顧客→オペレーターのブラウザ） */
export function addDialClients(
  vr: InstanceType<typeof VoiceResponse>,
  operatorIds: string[],
  recordId: string,
  opts: { timeout?: number; timeLimit?: number } = {},
) {
  const dial = vr.dial({
    timeout: opts.timeout ?? 20,
    timeLimit: opts.timeLimit,
    action: appUrl(`/api/twilio/dial-result?recordId=${recordId}`),
    method: "POST",
  });
  for (const id of operatorIds) {
    const c = dial.client();
    c.identity(id);
    c.parameter({ name: "recordId", value: recordId });
  }
}

export interface BillingRates {
  per_call_jpy: number;
  per_min_pstn_jpy: number;
  per_min_byoc_jpy: number;
  per_min_ai_jpy: number;
}

/** 利用料金（円）: 発信1回あたり ＋ 通話分数（1分単位で切り上げ）× 回線の単価 ＋ AI 区間の分数 × AI 単価 */
export function usageFeeJpy(
  rates: BillingRates,
  opts: { durationSec: number; carrierMode: string | null; aiMode: string; aiSec?: number },
): number {
  const perMin = opts.carrierMode === "byoc_sip" && process.env.TWILIO_USE_BYOC === "true" ? rates.per_min_byoc_jpy : rates.per_min_pstn_jpy;
  let fee = Number(rates.per_call_jpy) + Math.ceil(Math.max(0, opts.durationSec) / 60) * Number(perMin);
  if (opts.aiMode === "ai_hybrid") fee += Math.ceil(Math.max(0, opts.aiSec ?? opts.durationSec) / 60) * Number(rates.per_min_ai_jpy);
  return Math.round(fee * 100) / 100;
}
