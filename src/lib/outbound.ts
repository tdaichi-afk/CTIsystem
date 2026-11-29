import "server-only";
import { appUrl, buildDialTo, getTwilio } from "./twilio";

/** Twilio REST で顧客へ発信（AIハイブリッド／人間直接の両モード） */
export async function placeOutboundCall(opts: {
  recordId: string;
  phone: string;
  aiMode: "ai_hybrid" | "human_direct";
  carrierMode: string | null;
  callerId?: string | null;
  ringTimeoutSec?: number | null;
}): Promise<string> {
  const target = buildDialTo(opts.phone, opts.carrierMode);
  const path = opts.aiMode === "human_direct" ? "/api/twilio/direct-connect" : "/api/twilio/voice";
  const call = await getTwilio().calls.create({
    to: target.to,
    from: opts.callerId || process.env.TWILIO_PHONE_NUMBER!,
    ...(target.byoc ? { byoc: target.byoc } : {}),
    url: appUrl(`${path}?recordId=${opts.recordId}`),
    method: "POST",
    timeout: opts.ringTimeoutSec || 14,
    statusCallback: appUrl(`/api/twilio/status?recordId=${opts.recordId}`),
    statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
    statusCallbackMethod: "POST",
    record: true,
    recordingChannels: "dual",
    recordingStatusCallback: appUrl(`/api/twilio/recording?recordId=${opts.recordId}`),
    recordingStatusCallbackEvent: ["completed"],
    machineDetection: "Enable",
    asyncAmd: "true",
    asyncAmdStatusCallback: appUrl(`/api/twilio/amd?recordId=${opts.recordId}`),
    asyncAmdStatusCallbackMethod: "POST",
  });
  return call.sid;
}
