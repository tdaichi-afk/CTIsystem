import { config } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// server/.env があれば優先し、なければリポジトリルートの .env / .env.local を読む
for (const p of [".env", "../.env.local", "../.env"]) {
  const full = resolve(process.cwd(), p);
  if (existsSync(full)) config({ path: full, override: false });
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`環境変数 ${name} が未設定です`);
  return v;
}

export const env = {
  port: Number(process.env.PORT || 8080),
  supabaseUrl: required("NEXT_PUBLIC_SUPABASE_URL"),
  supabaseServiceKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  twilioSid: required("TWILIO_ACCOUNT_SID"),
  twilioToken: required("TWILIO_AUTH_TOKEN"),
  twilioNumber: process.env.TWILIO_PHONE_NUMBER || "",
  useByoc: process.env.TWILIO_USE_BYOC === "true",
  byocTrunkSid: process.env.TWILIO_BYOC_TRUNK_SID || "",
  byocSipDomain: process.env.TWILIO_BYOC_SIP_DOMAIN || "",
  deepgramKey: process.env.DEEPGRAM_API_KEY || "",
  deepgramModel: process.env.DEEPGRAM_MODEL || "nova-3",
  /** 音声認識: elevenlabs（既定）/ deepgram */
  sttProvider: (process.env.STT_PROVIDER || "elevenlabs").toLowerCase(),
  elevenlabsKey: process.env.ELEVENLABS_API_KEY || "",
  /** 地域を指定するときに変える（例: wss://api.us.elevenlabs.io/v1/speech-to-text/realtime） */
  elevenlabsSttUrl: process.env.ELEVENLABS_STT_URL || "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
  elevenlabsSttModel: process.env.ELEVENLABS_STT_MODEL || "scribe_v3_live",
  /** 無音がこの秒数続いたら話し終わりとみなす（0.192〜3.0） */
  elevenlabsVadSilenceSecs: Math.min(3, Math.max(0.2, Number(process.env.ELEVENLABS_VAD_SILENCE_SECS || 0.4))),
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-haiku-5-5",
  appUrl: (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, ""),
  dialerIntervalMs: Number(process.env.DIALER_INTERVAL_MS || 2000),
};
