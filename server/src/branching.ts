import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env.js";

export interface ScriptExit {
  id: string;
  priority: number;
  label: string;
  keywords: string[];
  exclude_keywords: string[];
  force_interrupt: boolean;
  target_node_id: string | null;
}

export interface ScriptFaq {
  id: string;
  title: string;
  keywords: string[];
  transcript_text: string;
  mulaw_base64_cache: string | null;
  post_action: "return_previous" | "transfer" | "goto_node";
  target_node_id: string | null;
}

/** 留守番電話・自動音声の定型フレーズ */
const ROBOT_PHRASES = [
  "留守番電話",
  "留守電",
  "発信音の後",
  "発信音のあと",
  "ピーという発信音",
  "メッセージをお話しください",
  "メッセージを録音",
  "おかけになった電話",
  "電波の届かない",
  "電源が入っていない",
  "ただいま電話に出ることができません",
  "電話に出ることができません",
  "お客様のご都合により",
  "現在使われておりません",
  "この電話は",
];

const normalize = (s: string) => s.replace(/[\s、。！？!?,.]/g, "").toLowerCase();

export function isRobotPhrase(text: string): boolean {
  const t = normalize(text);
  return ROBOT_PHRASES.some((p) => t.includes(normalize(p)));
}

function hit(text: string, words: string[]): boolean {
  return words.some((w) => w.trim() && text.includes(normalize(w)));
}

export function matchFaq(text: string, faqs: ScriptFaq[]): ScriptFaq | null {
  const t = normalize(text);
  return faqs.find((f) => f.keywords?.length && hit(t, f.keywords)) ?? null;
}

export function matchExit(text: string, exits: ScriptExit[], opts: { forceOnly?: boolean } = {}): ScriptExit | null {
  const t = normalize(text);
  const sorted = [...exits].sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  for (const e of sorted) {
    if (opts.forceOnly && !e.force_interrupt) continue;
    if (!e.keywords?.length) continue;
    if (hit(t, e.keywords) && !hit(t, e.exclude_keywords ?? [])) return e;
  }
  return null;
}

let anthropic: Anthropic | null = null;

/**
 * キーワードで判定できなかった発話を Claude で分類する。
 * 戻り値: { kind: "exit" | "faq", id } または null（該当なし）
 */
export async function classifyWithClaude(
  utterance: string,
  aiLine: string,
  exits: ScriptExit[],
  faqs: ScriptFaq[],
): Promise<{ kind: "exit" | "faq"; id: string } | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const options = [
    ...exits.filter((e) => e.target_node_id).map((e) => ({ id: `exit:${e.id}`, desc: `${e.label}${e.keywords?.length ? `（例: ${e.keywords.slice(0, 5).join("、")}）` : ""}` })),
    ...faqs.map((f) => ({ id: `faq:${f.id}`, desc: `質問「${f.title}」${f.keywords?.length ? `（例: ${f.keywords.slice(0, 5).join("、")}）` : ""}` })),
  ];
  if (options.length === 0) return null;
  anthropic ??= new Anthropic({ timeout: 4000, maxRetries: 0 });
  try {
    const res = await anthropic.messages.create({
      model: env.anthropicModel,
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
  } catch (e) {
    console.warn("[claude] classify failed", e instanceof Error ? e.message : e);
    return null;
  }
}
