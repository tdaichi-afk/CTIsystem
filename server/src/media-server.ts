import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { appendTranscript, db } from "./supabase.js";
import { DeepgramStream, pickKeyterms, type DgTranscript } from "./deepgram.js";
import { CallBroadcaster } from "./realtime.js";
import { classifyWithClaude, isRobotPhrase, matchExit, matchFaq, type ScriptExit, type ScriptFaq } from "./branching.js";
import { hangupCall } from "./twilio.js";

/* ------------------------------------------------------------------ */
/* 型                                                                  */
/* ------------------------------------------------------------------ */

interface ScriptNode {
  id: string;
  node_type: "play_audio" | "transfer" | "hangup";
  name: string;
  transcript_text: string;
  mulaw_base64_cache: string | null;
  allow_barge_in: boolean;
  append_hold_audio: boolean;
  auto_tag: string | null;
  exits: ScriptExit[];
  fallback_node_id: string | null;
}

interface ScriptSettings {
  max_total_sec: number;
  max_ai_sec: number;
  max_operator_sec: number;
  no_response_timeout_sec: number;
  max_timeout_retries: number;
}

interface TwilioMessage {
  event: "connected" | "start" | "media" | "mark" | "stop" | "dtmf";
  streamSid?: string;
  start?: {
    streamSid: string;
    callSid: string;
    tracks: string[];
    customParameters?: Record<string, string>;
  };
  media?: { track?: "inbound" | "outbound"; payload: string };
  mark?: { name: string };
}

const RESULT_TAGS = new Set(["no_answer", "absent", "send_materials", "callback", "appointment", "ng"]);
/** 留守電判定の対象: 通話開始からこの秒数以内に話し始めた発話 */
const ROBOT_WINDOW_MS = 5000;
/** 1メッセージあたりの μ-law バイト数（= 0.4秒） */
const CHUNK_BYTES = 3200;

/* ------------------------------------------------------------------ */
/* AIハイブリッド通話セッション（双方向 <Connect><Stream>）               */
/* ------------------------------------------------------------------ */

type Judgement = { kind: "faq"; faq: ScriptFaq } | { kind: "exit"; exit: ScriptExit } | null;

class AiCallSession {
  private streamSid = "";
  private callSid = "";
  private recordId = "";
  private nodes = new Map<string, ScriptNode>();
  private faqs: ScriptFaq[] = [];
  private settings: ScriptSettings = {
    max_total_sec: 600,
    max_ai_sec: 200,
    max_operator_sec: 400,
    no_response_timeout_sec: 6,
    max_timeout_retries: 2,
  };
  private current: ScriptNode | null = null;
  private lastAiLine = "";
  private state: "init" | "playing" | "listening" | "deciding" | "transferring" | "ending" = "init";
  private playingKind: "node" | "faq" = "node";
  private playingFaq: ScriptFaq | null = null;
  private markSeq = 0;
  private pendingMark = "";
  private retries = 0;
  private startedAt = Date.now();
  private utteranceStartAt: number | null = null;
  private finalBuffer = "";
  /** 割り込み不可の録音を流している間に聞こえた言葉（録音が終わったらすぐ判定する） */
  private heardWhilePlaying = "";
  private preJudge: { node: ScriptNode; text: string; result: Promise<Judgement> } | null = null;
  private noResponseTimer: NodeJS.Timeout | null = null;
  private aiLimitTimer: NodeJS.Timeout | null = null;
  private totalLimitTimer: NodeJS.Timeout | null = null;
  private dg: DeepgramStream;
  private bc: CallBroadcaster | null = null;
  private endedByUs = false;

  constructor(private readonly ws: WebSocket) {
    this.dg = new DeepgramStream({
      onTranscript: (t) => this.onTranscript(t),
      onUtteranceEnd: () => this.flushUtterance(),
      onSpeechStarted: () => {
        this.utteranceStartAt ??= Date.now();
      },
    });
  }

  async start(msg: NonNullable<TwilioMessage["start"]>) {
    this.streamSid = msg.streamSid;
    this.callSid = msg.callSid;
    this.recordId = msg.customParameters?.recordId ?? "";
    this.startedAt = Date.now();
    this.bc = new CallBroadcaster(this.recordId);
    // 音声認識はスクリプトを読み込んでからつなぐ（それまでの音声はためておく）

    const { data: rec } = await db.from("call_records").select("id, task_id, script_id").eq("id", this.recordId).maybeSingle();
    if (!rec) {
      console.error("[ai] call record not found", this.recordId);
      return this.end("normal");
    }
    let scriptId: string | null = rec.script_id;
    if (!scriptId && rec.task_id) {
      const { data: task } = await db.from("call_tasks").select("script_id").eq("id", rec.task_id).maybeSingle();
      scriptId = task?.script_id ?? null;
    }
    if (!scriptId) return this.end("normal");

    const [{ data: script }, { data: nodes }, { data: faqs }] = await Promise.all([
      db.from("scripts").select("initial_node_id, settings").eq("id", scriptId).maybeSingle(),
      db.from("script_nodes").select("*").eq("script_id", scriptId),
      db.from("script_faqs").select("*").eq("script_id", scriptId),
    ]);
    this.settings = { ...this.settings, ...(script?.settings ?? {}) };
    for (const n of (nodes ?? []) as ScriptNode[]) this.nodes.set(n.id, n);
    this.faqs = (faqs ?? []) as ScriptFaq[];
    // スクリプトのキーワード（料金・会社名など）を聞き取りやすくする
    this.dg.connect(
      pickKeyterms([
        ...[...this.nodes.values()].flatMap((n) => (n.exits ?? []).flatMap((e) => e.keywords ?? [])),
        ...this.faqs.flatMap((f) => f.keywords ?? []),
      ]),
    );

    this.aiLimitTimer = setTimeout(() => {
      if (this.state !== "transferring" && this.state !== "ending") {
        void appendTranscript(this.recordId, { role: "system", text: "AI通話の上限時間に達したため終了しました" });
        void this.end("normal");
      }
    }, this.settings.max_ai_sec * 1000);
    this.totalLimitTimer = setTimeout(() => {
      void appendTranscript(this.recordId, { role: "system", text: "通話の上限時間に達したため終了しました" });
      void this.end("normal");
    }, this.settings.max_total_sec * 1000);

    const first = (script?.initial_node_id && this.nodes.get(script.initial_node_id)) || [...this.nodes.values()][0];
    if (!first) return this.end("normal");
    await this.playNode(first);
  }

  /* ---------------- 再生 ---------------- */

  private sendAudio(base64: string | null) {
    if (!base64 || this.ws.readyState !== WebSocket.OPEN) return;
    const buf = Buffer.from(base64, "base64");
    for (let i = 0; i < buf.length; i += CHUNK_BYTES) {
      this.ws.send(
        JSON.stringify({
          event: "media",
          streamSid: this.streamSid,
          media: { payload: buf.subarray(i, i + CHUNK_BYTES).toString("base64") },
        }),
      );
    }
  }

  private sendMark(): string {
    const name = `m${++this.markSeq}`;
    this.pendingMark = name;
    this.ws.send(JSON.stringify({ event: "mark", streamSid: this.streamSid, mark: { name } }));
    return name;
  }

  private clearAudio() {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ event: "clear", streamSid: this.streamSid }));
    this.pendingMark = "";
  }

  private async playNode(node: ScriptNode, opts: { isRetry?: boolean } = {}) {
    if (this.state === "ending") return;
    this.clearTimers();
    if (!opts.isRetry) this.retries = 0;
    this.current = node;
    this.playingKind = "node";
    this.playingFaq = null;
    this.state = "playing";
    this.resetHeard();
    this.lastAiLine = node.transcript_text;
    void appendTranscript(this.recordId, { role: "ai", text: node.transcript_text, node_id: node.id });
    this.bc?.send("node", { nodeId: node.id, name: node.name, nodeType: node.node_type });

    if (node.auto_tag && RESULT_TAGS.has(node.auto_tag)) {
      void db.from("call_records").update({ result_status: node.auto_tag }).eq("id", this.recordId);
    }
    if (node.node_type === "transfer") {
      this.state = "transferring";
      await this.triggerHandoff();
    }
    if (!node.mulaw_base64_cache) {
      console.warn(`[ai] node ${node.id} has no audio cache`);
    }
    this.sendAudio(node.mulaw_base64_cache);
    this.sendMark();
  }

  private playFaq(faq: ScriptFaq) {
    this.clearTimers();
    this.playingKind = "faq";
    this.playingFaq = faq;
    this.state = "playing";
    this.resetHeard();
    this.lastAiLine = faq.transcript_text;
    void appendTranscript(this.recordId, { role: "ai", text: faq.transcript_text });
    this.bc?.send("node", { faqId: faq.id, name: faq.title, nodeType: "faq" });
    this.sendAudio(faq.mulaw_base64_cache);
    this.sendMark();
  }

  /** 再生完了（Twilio からの mark 受信） */
  onMark(name: string) {
    if (name !== this.pendingMark) return;
    this.pendingMark = "";
    if (this.playingKind === "faq" && this.playingFaq) {
      const faq = this.playingFaq;
      this.playingFaq = null;
      this.playingKind = "node";
      if (faq.post_action === "transfer") {
        const t = [...this.nodes.values()].find((n) => n.node_type === "transfer");
        if (t) return void this.playNode(t);
      } else if (faq.post_action === "goto_node" && faq.target_node_id) {
        const t = this.nodes.get(faq.target_node_id);
        if (t) return void this.playNode(t);
      }
      // return_previous: 直前のカードの反応待ちに戻る
      return this.listen();
    }
    const node = this.current;
    if (!node) return;
    if (node.node_type === "hangup") return void this.end("normal");
    if (node.node_type === "transfer") {
      // 保留音（無音）を流し切っても誰も代わらなかった
      void this.handoffTimeout();
      return;
    }
    this.listen();
  }

  private listen() {
    if (this.state === "ending" || this.state === "transferring") return;
    this.state = "listening";
    // 録音中に返事があったなら、待たずにその言葉で次へ進む
    if (this.heardWhilePlaying && this.current) {
      void this.decideHeard(this.current);
      return;
    }
    this.armNoResponseTimer();
  }

  private resetHeard() {
    this.heardWhilePlaying = "";
    this.preJudge = null;
  }

  private armNoResponseTimer() {
    if (this.noResponseTimer) clearTimeout(this.noResponseTimer);
    this.noResponseTimer = setTimeout(() => void this.onNoResponse(), this.settings.no_response_timeout_sec * 1000);
  }

  private async onNoResponse() {
    if (this.state !== "listening" || !this.current) return;
    if (this.retries < this.settings.max_timeout_retries) {
      this.retries++;
      void appendTranscript(this.recordId, { role: "system", text: `無応答のため再生し直します（${this.retries}回目）` });
      return this.playNode(this.current, { isRetry: true });
    }
    const fb = this.current.fallback_node_id && this.nodes.get(this.current.fallback_node_id);
    if (fb) return this.playNode(fb);
    void appendTranscript(this.recordId, { role: "system", text: "無応答のため終話しました" });
    return this.end("normal");
  }

  /* ---------------- 音声認識 ---------------- */

  onAudio(payload: string) {
    this.dg.send(Buffer.from(payload, "base64"));
  }

  private onTranscript(t: DgTranscript) {
    if (this.state === "ending") return;
    if (t.text) {
      this.utteranceStartAt ??= Date.now();
      this.bc?.send("interim", { role: "customer", text: this.finalBuffer + t.text, final: t.isFinal });
      if (this.noResponseTimer) {
        clearTimeout(this.noResponseTimer);
        this.noResponseTimer = null;
      }
      // 留守電の定型フレーズ（通話開始5秒以内の発話）
      if (this.utteranceStartAt - this.startedAt <= ROBOT_WINDOW_MS && isRobotPhrase(this.finalBuffer + t.text)) {
        void this.onRobot(this.finalBuffer + t.text);
        return;
      }
      // バージイン: 相手が話し始めたら再生停止
      if (this.state === "playing") {
        const bargeAllowed = this.playingKind === "faq" ? true : !!this.current?.allow_barge_in;
        const forced = this.current ? matchExit(this.finalBuffer + t.text, this.current.exits, { forceOnly: true }) : null;
        if ((bargeAllowed && (this.finalBuffer + t.text).length >= 2) || forced) {
          this.clearAudio();
          this.state = "listening";
        }
      }
    }
    if (t.isFinal && t.text) this.finalBuffer += t.text;
    if (t.speechFinal) this.flushUtterance();
  }

  private flushUtterance() {
    const text = this.finalBuffer.trim();
    this.finalBuffer = "";
    this.utteranceStartAt = null;
    if (!text) return;
    void appendTranscript(this.recordId, { role: "customer", text });
    void this.decide(text);
  }

  private async onRobot(text: string) {
    if (this.state === "ending") return;
    void appendTranscript(this.recordId, { role: "customer", text });
    void appendTranscript(this.recordId, { role: "system", text: "留守番電話を検知したため即切断しました" });
    await db.from("call_records").update({ end_reason: "robot", result_status: "no_answer" }).eq("id", this.recordId);
    await this.end(null);
  }

  /* ---------------- 分岐判定 ---------------- */

  private async decide(text: string) {
    if (!this.current || this.state === "ending" || this.state === "transferring" || this.state === "deciding") return;
    if (this.state === "playing") {
      // 再生中（割り込み不可）は強制割込ルートだけすぐ判定する
      const forced = matchExit(text, this.current.exits, { forceOnly: true });
      if (forced) return this.gotoExit(forced);
      // それ以外は捨てずに残し、録音を流している間に判定を始めておく（録音が終わったらすぐ次へ）
      if (this.playingKind === "node") {
        this.heardWhilePlaying = `${this.heardWhilePlaying}${text}`;
        const node = this.current;
        this.preJudge = { node, text: this.heardWhilePlaying, result: this.judge(node, this.heardWhilePlaying) };
      }
      return;
    }
    const node = this.current;
    this.state = "deciding";
    const res = await this.judge(node, text);
    if (this.state !== "deciding" || this.current !== node) return;
    this.applyJudgement(node, res);
  }

  /** 録音中に聞こえた言葉で判定する（判定は録音中に始めているので、待ち時間はほぼない） */
  private async decideHeard(node: ScriptNode) {
    const text = this.heardWhilePlaying;
    const pre = this.preJudge;
    this.resetHeard();
    this.state = "deciding";
    const res = pre && pre.node === node && pre.text === text ? await pre.result : await this.judge(node, text);
    if (this.state !== "deciding" || this.current !== node) return;
    this.applyJudgement(node, res);
  }

  /** 発話がどこに当てはまるか（よくある質問 → キーワード → AI の順） */
  private async judge(node: ScriptNode, text: string): Promise<Judgement> {
    const faq = matchFaq(text, this.faqs);
    if (faq) return { kind: "faq", faq };
    const exit = matchExit(text, node.exits);
    if (exit) return { kind: "exit", exit };
    const res = await classifyWithClaude(text, this.lastAiLine, node.exits, this.faqs);
    if (res?.kind === "faq") {
      const f = this.faqs.find((x) => x.id === res.id);
      if (f) return { kind: "faq", faq: f };
    }
    if (res?.kind === "exit") {
      const e = node.exits.find((x) => x.id === res.id);
      if (e) return { kind: "exit", exit: e };
    }
    return null;
  }

  private applyJudgement(node: ScriptNode, res: Judgement) {
    if (res?.kind === "faq") return this.playFaq(res.faq);
    if (res?.kind === "exit") return this.gotoExit(res.exit);
    const fb = node.fallback_node_id && this.nodes.get(node.fallback_node_id);
    if (fb) return void this.playNode(fb);
    this.state = "listening";
    this.armNoResponseTimer();
  }

  private gotoExit(exit: ScriptExit) {
    void appendTranscript(this.recordId, { role: "system", text: `判定: ${exit.label}` });
    const target = exit.target_node_id && this.nodes.get(exit.target_node_id);
    if (target) return void this.playNode(target);
    this.state = "listening";
    this.armNoResponseTimer();
  }

  /* ---------------- 引き継ぎ・終了 ---------------- */

  private async triggerHandoff() {
    await db
      .from("call_records")
      .update({ handoff_status: "triggered_unanswered" })
      .eq("id", this.recordId)
      .eq("handoff_status", "not_triggered");
    void appendTranscript(this.recordId, { role: "system", text: "オペレーターへの引き継ぎを要求しました" });
    this.bc?.send("handoff", { recordId: this.recordId });
  }

  private async handoffTimeout() {
    const { data } = await db.from("call_records").select("handoff_status").eq("id", this.recordId).maybeSingle();
    if (data?.handoff_status === "transferred") return;
    await db.from("call_records").update({ handoff_status: "transfer_failed" }).eq("id", this.recordId);
    void appendTranscript(this.recordId, { role: "system", text: "オペレーターが応答しなかったため終話しました" });
    await this.end("normal");
  }

  /** AI側から通話を終了する（reason=null の場合は end_reason を変更しない） */
  private async end(reason: "normal" | null) {
    if (this.state === "ending") return;
    this.state = "ending";
    this.endedByUs = true;
    this.clearTimers();
    if (reason) {
      await db.from("call_records").update({ end_reason: reason }).eq("id", this.recordId).is("end_reason", null);
    }
    await hangupCall(this.callSid);
  }

  private clearTimers() {
    if (this.noResponseTimer) clearTimeout(this.noResponseTimer);
    this.noResponseTimer = null;
  }

  async onStop() {
    this.flushUtterance();
    this.clearTimers();
    if (this.aiLimitTimer) clearTimeout(this.aiLimitTimer);
    if (this.totalLimitTimer) clearTimeout(this.totalLimitTimer);
    this.dg.close();
    this.bc?.close();
    if (!this.endedByUs && this.recordId) {
      // 有人切替（TwiML 更新）でもストリームは停止するため、その場合は相手切断扱いにしない
      const { data } = await db.from("call_records").select("handoff_status").eq("id", this.recordId).maybeSingle();
      if (data && data.handoff_status !== "transferred") {
        await db
          .from("call_records")
          .update({ end_reason: "customer_hangup" })
          .eq("id", this.recordId)
          .is("end_reason", null);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 文字起こし専用セッション（一方向 <Start><Stream>, both_tracks）          */
/* human_direct 通話・有人切替後の通話で使用                               */
/* ------------------------------------------------------------------ */

class MonitorSession {
  private recordId = "";
  private bc: CallBroadcaster | null = null;
  private streams: Record<"inbound" | "outbound", { dg: DeepgramStream; role: "customer" | "operator"; buf: string }> | null = null;

  start(msg: NonNullable<TwilioMessage["start"]>) {
    this.recordId = msg.customParameters?.recordId ?? "";
    const inboundRole = (msg.customParameters?.inboundRole as "customer" | "operator") || "customer";
    const outboundRole = inboundRole === "customer" ? "operator" : "customer";
    this.bc = new CallBroadcaster(this.recordId);
    const make = (track: "inbound" | "outbound", role: "customer" | "operator") => {
      const s = {
        role,
        buf: "",
        dg: new DeepgramStream({
          onTranscript: (t) => {
            if (t.text) this.bc?.send("interim", { role, text: s.buf + t.text, final: t.isFinal });
            if (t.isFinal && t.text) s.buf += t.text;
            if (t.speechFinal) this.flush(track);
          },
          onUtteranceEnd: () => this.flush(track),
        }),
      };
      s.dg.connect();
      return s;
    };
    this.streams = { inbound: make("inbound", inboundRole), outbound: make("outbound", outboundRole) };
  }

  private flush(track: "inbound" | "outbound") {
    const s = this.streams?.[track];
    if (!s) return;
    const text = s.buf.trim();
    s.buf = "";
    if (text) void appendTranscript(this.recordId, { role: s.role, text });
  }

  onAudio(track: "inbound" | "outbound" | undefined, payload: string) {
    this.streams?.[track ?? "inbound"]?.dg.send(Buffer.from(payload, "base64"));
  }

  onStop() {
    this.flush("inbound");
    this.flush("outbound");
    this.streams?.inbound.dg.close();
    this.streams?.outbound.dg.close();
    this.bc?.close();
  }
}

/* ------------------------------------------------------------------ */
/* WebSocket サーバー                                                   */
/* ------------------------------------------------------------------ */

export function attachMediaServer(server: Server, path = "/media-stream") {
  const wss = new WebSocketServer({ server, path });
  wss.on("connection", (ws) => {
    let session: AiCallSession | MonitorSession | null = null;

    ws.on("message", async (raw) => {
      let msg: TwilioMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      try {
        switch (msg.event) {
          case "start": {
            const mode = msg.start?.customParameters?.mode;
            if (mode === "monitor") {
              const s = new MonitorSession();
              session = s;
              s.start(msg.start!);
            } else {
              const s = new AiCallSession(ws);
              session = s;
              await s.start(msg.start!);
            }
            console.log(`[media] start ${mode} record=${msg.start?.customParameters?.recordId}`);
            break;
          }
          case "media":
            if (!msg.media) break;
            if (session instanceof AiCallSession) {
              if (msg.media.track !== "outbound") session.onAudio(msg.media.payload);
            } else if (session instanceof MonitorSession) {
              session.onAudio(msg.media.track, msg.media.payload);
            }
            break;
          case "mark":
            if (session instanceof AiCallSession && msg.mark) session.onMark(msg.mark.name);
            break;
          case "stop":
            await session?.onStop();
            session = null;
            break;
        }
      } catch (e) {
        console.error("[media] handler error", e);
      }
    });

    ws.on("close", () => {
      void session?.onStop();
      session = null;
    });
  });
  console.log(`[media] WebSocket listening on ${path}`);
  return wss;
}
