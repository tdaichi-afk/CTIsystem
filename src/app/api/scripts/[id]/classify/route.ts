import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { classifyUtterance } from "@/lib/claude";
import type { ScriptExit, ScriptFaq } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * 分岐テスト: キーワードで決まらなかった発話を、通話中と同じ AI 判定にかける。
 * 編集中（未保存）のスクリプトでも試せるよう、ルートと質問は画面から受け取る。DB は読まない・書かない。
 */
export async function POST(req: Request) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  if (!process.env.ANTHROPIC_API_KEY) return NextResponse.json({ result: null, note: "ANTHROPIC_API_KEY が未設定のため AI 判定は使えません" });
  const b = (await req.json().catch(() => ({}))) as { text?: string; aiLine?: string; exits?: ScriptExit[]; faqs?: ScriptFaq[] };
  const text = (b.text ?? "").trim().slice(0, 500);
  if (!text) return NextResponse.json({ error: "発話を入力してください" }, { status: 400 });
  try {
    const result = await classifyUtterance(
      text,
      (b.aiLine ?? "").slice(0, 1000),
      (b.exits ?? []).slice(0, 50).map((e) => ({ id: String(e.id), label: String(e.label ?? ""), keywords: (e.keywords ?? []).map(String), target_node_id: e.target_node_id ?? null })),
      (b.faqs ?? []).slice(0, 100).map((f) => ({ id: String(f.id), title: String(f.title ?? ""), keywords: (f.keywords ?? []).map(String) })),
    );
    return NextResponse.json({ result });
  } catch (e) {
    console.error("classify failed", e);
    return NextResponse.json({ result: null, note: "AI 判定に失敗しました（ANTHROPIC_API_KEY を確認してください）" });
  }
}
