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
