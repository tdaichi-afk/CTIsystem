import WebSocket from "ws";
import { env } from "./env.js";

export interface DgTranscript {
  text: string;
  isFinal: boolean;
  speechFinal: boolean;
}

/**
 * Deepgram Streaming（nova-2 / 日本語 / 8kHz μ-law）への接続。
 * Twilio Media Streams の音声をそのまま転送する。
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

  connect() {
    if (!env.deepgramKey) {
      console.warn("[deepgram] DEEPGRAM_API_KEY 未設定のため文字起こしを無効化");
      return;
    }
    const params = new URLSearchParams({
      model: "nova-2",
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
    this.ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: { Authorization: `Token ${env.deepgramKey}` },
    });
    this.ws.on("open", () => {
      for (const b of this.queue) this.ws?.send(b);
      this.queue = [];
      this.keepAlive = setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "KeepAlive" }));
      }, 8000);
    });
    this.ws.on("message", (raw) => {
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
    this.ws.on("error", (e) => console.error("[deepgram] error", e.message));
    this.ws.on("close", () => {
      if (this.keepAlive) clearInterval(this.keepAlive);
    });
  }

  send(audio: Buffer) {
    if (this.closed || !this.ws) return;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(audio);
    else if (this.ws.readyState === WebSocket.CONNECTING && this.queue.length < 500) this.queue.push(audio);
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
