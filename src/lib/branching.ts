/**
 * 分岐のキーワード判定（画面のテスト用）。
 * 通話中の判定（server/src/branching.ts の matchFaq / matchExit）と同じ規則。変えるときは両方を直す。
 */
import type { ScriptExit, ScriptFaq } from "./types";

const normalize = (s: string) => s.replace(/[\s、。！？!?,.]/g, "").toLowerCase();

/** 当たったキーワードを返す（なければ null） */
function hitWord(text: string, words: string[] | null | undefined): string | null {
  return (words ?? []).find((w) => w.trim() && text.includes(normalize(w))) ?? null;
}

export function matchFaq(text: string, faqs: ScriptFaq[]): { faq: ScriptFaq; word: string } | null {
  const t = normalize(text);
  for (const f of faqs) {
    const word = hitWord(t, f.keywords);
    if (word) return { faq: f, word };
  }
  return null;
}

export function matchExit(text: string, exits: ScriptExit[], opts: { forceOnly?: boolean } = {}): { exit: ScriptExit; word: string } | null {
  const t = normalize(text);
  const sorted = [...exits].sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  for (const e of sorted) {
    if (opts.forceOnly && !e.force_interrupt) continue;
    const word = hitWord(t, e.keywords);
    if (word && !hitWord(t, e.exclude_keywords)) return { exit: e, word };
  }
  return null;
}
