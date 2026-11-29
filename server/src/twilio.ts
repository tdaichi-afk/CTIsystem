import twilio from "twilio";
import { env } from "./env.js";

export const twilioClient = twilio(env.twilioSid, env.twilioToken);

export function appUrl(path: string) {
  return env.appUrl + path;
}

export function toE164(phone: string) {
  return phone.startsWith("+") ? phone : "+81" + phone.replace(/^0/, "");
}

/** carrier_mode に応じて BYOC SIP / 通常 PSTN の発信先を返す */
export function buildDialTo(phone: string, carrierMode: string | null | undefined): { to: string; byoc?: string } {
  if (carrierMode === "byoc_sip" && env.useByoc) {
    return { to: `sip:${phone}@${env.byocSipDomain}`, byoc: env.byocTrunkSid };
  }
  return { to: toE164(phone) };
}

export async function hangupCall(callSid: string | null | undefined) {
  if (!callSid) return;
  try {
    await twilioClient.calls(callSid).update({ status: "completed" });
  } catch (e) {
    console.warn("[twilio] hangup failed", callSid, e instanceof Error ? e.message : e);
  }
}
