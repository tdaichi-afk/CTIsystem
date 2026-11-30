import WebSocket from "ws";
import { env } from "./env.js";

export interface DgTranscript {
  text: string;
  isFinal: boolean;
  speechFinal: boolean;
}

/** 予備のモデル（新しいモデルに接続できなかったときに使う） */
const FALLBACK_MODEL = "nova-2";

/**
 * Deepgram Streaming（日本語 / 8kHz μ-law）への接続。Twilio Media Streams の音声をそのまま転送する。
 * モデルは DEEPGRAM_MODEL（既定 nova-3）。nova-3 ではスクリプトのキーワードを「聞き取りやすくする言葉」（keyterm）として渡す。
 */
export class DeepgramStream {
  private ws: WebSocket | null = null;
  private queue: Buffer[] = [];
  private keepAlive: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly handlers: {
      onTranscript: (t: DgTranscript) => void;
      onUtteranceEnd?: () => void;
      onSpeechStarted?: () => void;
    },
  ) {}

  connect(keyterms: string[] = [], model = env.deepgramModel) {
    if (!env.deepgramKey) {
      console.warn("[deepgram] DEEPGRAM_API_KEY 未設定のため文字起こしを無効化");
      this.closed = true;
      this.queue = [];
      return;
    }
    const params = new URLSearchParams({
      model,
      language: "ja",
      encoding: "mulaw",
      sample_rate: "8000",
      channels: "1",
      interim_results: "true",
      smart_format: "true",
      punctuate: "true",
      endpointing: "300",
      utterance_end_ms: "1000",
      vad_events: "true",
    });
    if (model.startsWith("nova-3")) for (const k of keyterms) params.append("keyterm", k);
    const ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: { Authorization: `Token ${env.deepgramKey}` },
    });
    this.ws = ws;
    // 新しいモデルやキーワードが受け付けられなかったら、予備のモデルでつなぎ直す（文字起こしが止まらないように）
    ws.on("unexpected-response", (_req, res) => {
      console.error(`[deepgram] ${model} に接続できません（HTTP ${res.statusCode}）`);
      ws.terminate();
      if (!this.closed && model !== FALLBACK_MODEL) this.connect([], FALLBACK_MODEL);
    });
    ws.on("open", () => {
      for (const b of this.queue) this.ws?.send(b);
      this.queue = [];
      this.keepAlive = setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "KeepAlive" }));
      }, 8000);
    });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "Results") {
          const text: string = msg.channel?.alternatives?.[0]?.transcript ?? "";
          if (text.trim()) {
            this.handlers.onTranscript({ text: text.replace(/\s+/g, ""), isFinal: !!msg.is_final, speechFinal: !!msg.speech_final });
          } else if (msg.speech_final) {
            this.handlers.onTranscript({ text: "", isFinal: true, speechFinal: true });
          }
        } else if (msg.type === "UtteranceEnd") {
          this.handlers.onUtteranceEnd?.();
        } else if (msg.type === "SpeechStarted") {
          this.handlers.onSpeechStarted?.();
        }
      } catch (e) {
        console.error("[deepgram] parse error", e);
      }
    });
    ws.on("error", (e) => console.error("[deepgram] error", e.message));
    ws.on("close", () => {
      if (this.keepAlive) clearInterval(this.keepAlive);
    });
  }

  send(audio: Buffer) {
    if (this.closed) return;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(audio);
    // 接続前（スクリプトの読み込み中）・接続中の音声はためておき、つながったら送る
    else if ((!this.ws || this.ws.readyState === WebSocket.CONNECTING) && this.queue.length < 500) this.queue.push(audio);
  }

  close() {
    this.closed = true;
    if (this.keepAlive) clearInterval(this.keepAlive);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "CloseStream" }));
      setTimeout(() => this.ws?.close(), 1500);
    } else {
      this.ws?.terminate();
    }
  }
}

/**
 * スクリプトの反応ルート・よくある質問のキーワードから、聞き取りやすくする言葉を選ぶ。
 * 長い（具体的な）言葉を優先し、最大 50 語。
 */
export function pickKeyterms(words: (string | null | undefined)[]): string[] {
  const uniq = [...new Set(words.map((w) => (w ?? "").trim()).filter((w) => w.length >= 2 && w.length <= 20))];
  return uniq.sort((a, b) => b.length - a.length).slice(0, 50);
}
