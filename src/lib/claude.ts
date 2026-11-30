import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { TranscriptEntry } from "./types";

const MODEL = process.env.ANTHROPIC_MODEL || "claude-haiku-5-5";

const ROLE_JA: Record<string, string> = { ai: "AI", customer: "顧客", operator: "オペレーター", system: "システム" };

/** 終話後の通話要約（日本語・3〜5行） */
export async function summarizeTranscript(entries: TranscriptEntry[]): Promise<string | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const lines = entries.filter((e) => e.role !== "system" && e.text.trim()).map((e) => `${ROLE_JA[e.role] ?? e.role}: ${e.text}`);
  if (lines.length === 0) return null;
  const client = new Anthropic();
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      output_config: { effort: "low" },
      system:
        "あなたはテレアポ（B2B電話営業）の通話記録を要約するアシスタントです。通話の文字起こしを読み、日本語で3〜5行の箇条書きにまとめてください。顧客の反応、課題・関心、次のアクション（再架電日時・資料送付先など）が分かれば必ず含めてください。前置きは不要です。",
      messages: [{ role: "user", content: lines.join("\n").slice(0, 60_000) }],
    });
    if (res.stop_reason === "refusal") return null;
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    return text || null;
  } catch (e) {
    console.error("summarizeTranscript failed", e);
    return null;
  }
}

const APPOINTMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["has_appointment", "datetime", "note"],
  properties: {
    has_appointment: { type: "boolean", description: "商談（アポ）の日時が通話の中で決まったか" },
    datetime: {
      anyOf: [{ type: "string" }, { type: "null" }],
      description: "決まった商談の開始日時。日本時間の ISO 8601（例: 2026-12-08T14:00:00+09:00）。時刻が決まっていなければ null",
    },
    note: { type: "string", description: "日時について通話で話された内容を短く（例:「来週火曜の午後2時」「来週前半の午前中」）。なければ空文字" },
  },
} as const;

/**
 * アポが取れた通話の文字起こしから、商談日時を読み取る。
 * 「来週の火曜」のような言い方は、架電日（calledAt）をもとに実際の日付にする。
 */
export async function extractAppointment(
  entries: TranscriptEntry[],
  calledAt: string,
): Promise<{ at: string | null; note: string } | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const lines = entries.filter((e) => e.role !== "system" && e.text.trim()).map((e) => `${ROLE_JA[e.role] ?? e.role}: ${e.text}`);
  if (lines.length === 0) return null;
  const called = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(calledAt));
  const client = new Anthropic();
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      output_config: { effort: "low", format: { type: "json_schema", schema: APPOINTMENT_SCHEMA } },
      system:
        "あなたはテレアポ（B2B電話営業）の通話記録から、決まった商談（アポ）の日時を読み取るアシスタントです。顧客が同意した日時だけを読み取り、候補として挙がっただけの日時は使わないでください。「来週の火曜」「明後日」のような言い方は、架電日時をもとに実際の日付にしてください。日付だけで時刻が決まっていない、または日時がはっきりしないときは datetime を null にし、話された内容を note に書いてください。",
      messages: [{ role: "user", content: `架電日時: ${called}（日本時間）\n\n${lines.join("\n").slice(0, 60_000)}` }],
    });
    if (res.stop_reason !== "end_turn") return null;
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    const j = JSON.parse(text) as { has_appointment: boolean; datetime: string | null; note: string };
    if (!j.has_appointment) return null;
    const at = j.datetime && !Number.isNaN(Date.parse(j.datetime)) ? new Date(j.datetime).toISOString() : null;
    const note = (j.note ?? "").trim();
    if (!at && !note) return null;
    return { at, note };
  } catch (e) {
    console.error("extractAppointment failed", e);
    return null;
  }
}

/**
 * キーワードで決まらなかった発話を分類する（分岐テスト用）。
 * 通話中の判定（server/src/branching.ts の classifyWithClaude）と同じ指示・同じモデル。
 */
export async function classifyUtterance(
  utterance: string,
  aiLine: string,
  exits: { id: string; label: string; keywords: string[]; target_node_id: string | null }[],
  faqs: { id: string; title: string; keywords: string[] }[],
): Promise<{ kind: "exit" | "faq"; id: string } | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const options = [
    ...exits.filter((e) => e.target_node_id).map((e) => ({ id: `exit:${e.id}`, desc: `${e.label}${e.keywords?.length ? `（例: ${e.keywords.slice(0, 5).join("、")}）` : ""}` })),
    ...faqs.map((f) => ({ id: `faq:${f.id}`, desc: `質問「${f.title}」${f.keywords?.length ? `（例: ${f.keywords.slice(0, 5).join("、")}）` : ""}` })),
  ];
  if (options.length === 0) return null;
  const client = new Anthropic({ timeout: 8000, maxRetries: 0 });
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 64,
    thinking: { type: "disabled" },
    output_config: { effort: "low" },
    system:
      "あなたは電話営業の自動応答で、相手の発話の意図を分類する判定器です。候補の中から最も当てはまるIDを1つだけ出力してください。どれにも当てはまらない、または聞き取れない場合は none と出力してください。ID以外は出力しないでください。",
    messages: [
      {
        role: "user",
        content: `直前のこちらの発話: ${aiLine || "（なし）"}\n相手の発話: ${utterance}\n\n候補:\n${options.map((o) => `${o.id} = ${o.desc}`).join("\n")}\nnone = 該当なし`,
      },
    ],
  });
  if (res.stop_reason === "refusal") return null;
  const out = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  const found = options.find((o) => out.includes(o.id));
  if (!found) return null;
  const [kind, id] = found.id.split(":") as ["exit" | "faq", string];
  return { kind, id };
}
