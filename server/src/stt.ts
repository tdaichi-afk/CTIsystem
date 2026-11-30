import WebSocket from "ws";
import { env } from "./env.js";
import { DeepgramStream, type DgTranscript } from "./deepgram.js";

/**
 * 音声認識（文字起こし）の共通の入口。
 * 既定は ElevenLabs Scribe（STT_PROVIDER=elevenlabs、ELEVENLABS_API_KEY が必要）。
 * ElevenLabs に接続できない・始められないときは、Deepgram（DEEPGRAM_API_KEY があれば）に自動で切り替える。
 */

export type SttTranscript = DgTranscript;
export interface SttHandlers {
  onTranscript: (t: SttTranscript) => void;
  onUtteranceEnd?: () => void;
  onSpeechStarted?: () => void;
}
export interface SttStream {
  connect(keyterms?: string[]): void;
  send(audio: Buffer): void;
  close(): void;
}

/* ------------------------------------------------------------------ */
/* ElevenLabs Scribe Realtime                                          */
/* ------------------------------------------------------------------ */

/** Twilio は 20ms（160 バイト）ずつ届く。ElevenLabs の推奨（0.1〜1 秒）に合わせて 100ms ずつ送る */
const SEND_BYTES = 800;
const RECONNECTS = 2;

class ElevenLabsStream implements SttStream {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private queue: Buffer[] = [];
  private lastPartial = "";
  private keyterms: string[] = [];
  private withKeyterms = true;
  private reconnects = 0;

  constructor(
    private readonly handlers: SttHandlers,
    /** 始められなかったとき（認証エラー・モデル不可など）に呼ぶ。ためていた音声を渡す */
    private readonly onFatal: (buffered: Buffer[]) => void,
  ) {}

  connect(keyterms: string[] = []) {
    this.keyterms = keyterms;
    this.open();
  }

  private url() {
    const v3 = env.elevenlabsSttModel.startsWith("scribe_v3");
    const p = new URLSearchParams({
      model_id: env.elevenlabsSttModel,
      audio_format: "ulaw_8000",
      language_code: "ja",
      // v3 は話の内容から話し終わりを予測する。v2 は無音の長さで区切る
      commit_strategy: v3 ? "turn_prediction" : "vad",
      vad_silence_threshold_secs: String(env.elevenlabsVadSilenceSecs),
    });
    if (this.withKeyterms) for (const k of this.keyterms) p.append("keyterms", k);
    return `${env.elevenlabsSttUrl}?${p}`;
  }

  private open() {
    this.ready = false;
    const ws = new WebSocket(this.url(), { headers: { "xi-api-key": env.elevenlabsKey } });
    this.ws = ws;
    ws.on("unexpected-response", (_req, res) => {
      console.error(`[scribe] 接続できません（HTTP ${res.statusCode}）`);
      ws.terminate();
      this.failBeforeReady();
    });
    ws.on("message", (raw) => {
      let msg: { message_type?: string; text?: string; error?: string };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      switch (msg.message_type) {
        case "session_started":
          this.ready = true;
          this.reconnects = 0;
          for (const b of this.queue) ws.send(this.message(b));
          this.queue = [];
          return;
        case "partial_transcript": {
          const text = (msg.text ?? "").replace(/\s+/g, "");
          if (!text || text === this.lastPartial) return; // 空・同じ内容の繰り返しは無視
          if (!this.lastPartial) this.handlers.onSpeechStarted?.();
          this.lastPartial = text;
          this.handlers.onTranscript({ text, isFinal: false, speechFinal: false });
          return;
        }
        case "committed_transcript":
        case "committed_transcript_with_timestamps": {
          const text = (msg.text ?? "").replace(/\s+/g, "");
          this.lastPartial = "";
          // 区切り（話し終わり）。文字がなければ区切りだけ伝える
          this.handlers.onTranscript({ text, isFinal: true, speechFinal: true });
          return;
        }
        default:
          if (msg.message_type && msg.error !== undefined) {
            console.error(`[scribe] ${msg.message_type}: ${msg.error}`);
            // キーワードの渡し方が受け付けられなかったときは、キーワードなしでつなぎ直す
            if (!this.ready && msg.message_type === "invalid_request" && this.withKeyterms && this.keyterms.length) {
              this.withKeyterms = false;
              ws.terminate();
              if (!this.closed) this.open();
              return;
            }
            if (!this.ready) {
              ws.terminate();
              this.failBeforeReady();
            }
          }
      }
    });
    ws.on("error", (e) => console.error("[scribe] error", e.message));
    ws.on("close", () => {
      if (this.closed || this.ws !== ws) return;
      if (!this.ready) return this.failBeforeReady();
      // 通話の途中で切れたらつなぎ直す
      if (this.reconnects++ < RECONNECTS) {
        console.warn("[scribe] 切断されたためつなぎ直します");
        this.open();
      } else {
        this.failBeforeReady();
      }
    });
  }

  private failed = false;
  private failBeforeReady() {
    if (this.failed || this.closed) return;
    this.failed = true;
    this.closed = true;
    const buffered = [...this.queue, ...this.pending];
    this.pending = [];
    this.queue = [];
    this.onFatal(buffered);
  }

  send(audio: Buffer) {
    if (this.closed) return;
    this.pending.push(audio);
    this.pendingBytes += audio.length;
    if (this.pendingBytes < SEND_BYTES) return;
    const chunk = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.message(chunk));
    else if (this.queue.length < 100) this.queue.push(chunk); // 接続前の約 10 秒分はためておく
  }

  private message(chunk: Buffer) {
    return JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: chunk.toString("base64"), commit: false, sample_rate: 8000 });
  }

  close() {
    this.closed = true;
    const ws = this.ws;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 8000 }));
      setTimeout(() => ws.close(), 1000);
    } else {
      ws?.terminate();
    }
  }
}

/* ------------------------------------------------------------------ */
/* 切り替え付きの入口                                                    */
/* ------------------------------------------------------------------ */

class SwitchingStt implements SttStream {
  private impl: SttStream;
  private keyterms: string[] = [];
  private connected = false;
  private closed = false;
  /** connect 前に届いた音声（スクリプトの読み込み中） */
  private early: Buffer[] = [];

  constructor(private readonly handlers: SttHandlers) {
    this.impl = useElevenLabs()
      ? new ElevenLabsStream(handlers, (buffered) => this.fallback(buffered))
      : new DeepgramStream(handlers);
  }

  private fallback(buffered: Buffer[]) {
    if (this.closed) return;
    if (!env.deepgramKey) {
      console.error("[stt] ElevenLabs が使えず、DEEPGRAM_API_KEY もないため文字起こしを止めます");
      return;
    }
    console.warn("[stt] ElevenLabs が使えないため Deepgram に切り替えます");
    const dg = new DeepgramStream(this.handlers);
    for (const b of buffered) dg.send(b);
    this.impl = dg;
    if (this.connected) dg.connect(this.keyterms);
  }

  connect(keyterms: string[] = []) {
    this.keyterms = keyterms;
    this.connected = true;
    this.impl.connect(keyterms);
    for (const b of this.early) this.impl.send(b);
    this.early = [];
  }

  send(audio: Buffer) {
    if (this.closed) return;
    if (!this.connected) {
      if (this.early.length < 500) this.early.push(audio);
      return;
    }
    this.impl.send(audio);
  }

  close() {
    this.closed = true;
    this.impl.close();
  }
}

function useElevenLabs() {
  const p = env.sttProvider;
  if (p === "deepgram") return false;
  if (!env.elevenlabsKey) {
    if (p === "elevenlabs") console.warn("[stt] ELEVENLABS_API_KEY が未設定のため Deepgram を使います");
    return false;
  }
  return true;
}

export function createStt(handlers: SttHandlers): SttStream {
  return new SwitchingStt(handlers);
}

/**
 * スクリプトの反応ルート・よくある質問のキーワードから、聞き取りやすくする言葉を選ぶ。
 * 長い（具体的な）言葉を優先し、最大 50 語。
 */
export function pickKeyterms(words: (string | null | undefined)[]): string[] {
  const uniq = [...new Set(words.map((w) => (w ?? "").trim()).filter((w) => w.length >= 2 && w.length <= 20))];
  return uniq.sort((a, b) => b.length - a.length).slice(0, 50);
}
