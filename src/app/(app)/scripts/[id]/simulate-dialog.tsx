"use client";

import * as React from "react";
import { RotateCcw, Send } from "lucide-react";
import { Button, Dialog, Input } from "@/components/ui";
import { matchExit, matchFaq } from "@/lib/branching";
import { STATUS_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { ScriptExit, ScriptFaq, ScriptNode } from "@/lib/types";

/**
 * 分岐テスト: お客様の返事を文字で入れて、どのカードに進むかを確かめる。
 * 判定の順番は通話中と同じ（よくある質問 → 反応ルートのキーワード → AI → 想定外の行き先）。
 * 編集中（未保存）の内容で試せる。音声は流さず、何も保存しない。
 */

type Line =
  | { role: "ai"; text: string; card: string; kind: "node" | "faq" | "transfer" | "hangup"; tag?: string | null }
  | { role: "customer"; text: string }
  | { role: "judge"; text: string; tone: "keyword" | "ai" | "none" | "end" };

const QUICK = ["はい", "結構です", "今忙しいので", "いくらかかるの？", "詳しく聞きたい", "来週の火曜の午後なら", "担当者は不在です"];

export function SimulateDialog({
  open,
  onClose,
  scriptId,
  initialNodeId,
  nodes,
  faqs,
}: {
  open: boolean;
  onClose: () => void;
  scriptId: string;
  initialNodeId: string | null;
  nodes: ScriptNode[];
  faqs: ScriptFaq[];
}) {
  const [lines, setLines] = React.useState<Line[]>([]);
  const [current, setCurrent] = React.useState<ScriptNode | null>(null);
  const [ended, setEnded] = React.useState(false);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [whilePlaying, setWhilePlaying] = React.useState(false);
  const bottom = React.useRef<HTMLDivElement>(null);
  const byId = React.useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const lastAiLine = React.useRef("");

  const play = React.useCallback(
    (node: ScriptNode | undefined | null, out: Line[]): { node: ScriptNode | null; ended: boolean } => {
      if (!node) {
        out.push({ role: "judge", text: "行き先のカードがありません。ここで反応待ちのまま止まります", tone: "none" });
        return { node: null, ended: false };
      }
      lastAiLine.current = node.transcript_text;
      const kind = node.node_type === "transfer" ? "transfer" : node.node_type === "hangup" ? "hangup" : "node";
      out.push({ role: "ai", text: node.transcript_text || "（セリフなし）", card: node.name || "無題", kind, tag: node.auto_tag });
      if (node.node_type === "transfer") {
        out.push({ role: "judge", text: "ここでオペレーターに代わります", tone: "end" });
        return { node, ended: true };
      }
      if (node.node_type === "hangup") {
        out.push({ role: "judge", text: "セリフを流して電話を切ります", tone: "end" });
        return { node, ended: true };
      }
      return { node, ended: false };
    },
    [],
  );

  const restart = React.useCallback(() => {
    const out: Line[] = [];
    const first = (initialNodeId && byId.get(initialNodeId)) || nodes[0];
    const r = play(first, out);
    setLines(out);
    setCurrent(r.node);
    setEnded(r.ended || !r.node);
    setText("");
  }, [byId, initialNodeId, nodes, play]);

  React.useEffect(() => {
    if (open) restart();
    // 開いたときだけ最初から
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [lines]);

  const transferNode = () => nodes.find((n) => n.node_type === "transfer");

  async function send(raw: string) {
    const said = raw.trim();
    if (!said || !current || ended || busy) return;
    const out: Line[] = [{ role: "customer", text: said }];
    const node = current;
    let next: { node: ScriptNode | null; ended: boolean } | null = null;

    const goExit = (e: ScriptExit) => {
      const target = e.target_node_id ? byId.get(e.target_node_id) : null;
      if (!target) {
        out.push({ role: "judge", text: `ルート「${e.label}」には行き先がありません。反応待ちのまま止まります`, tone: "none" });
        return { node, ended: false };
      }
      return play(target, out);
    };
    const goFaq = (f: ScriptFaq) => {
      lastAiLine.current = f.transcript_text;
      out.push({ role: "ai", text: f.transcript_text || "（回答なし）", card: `よくある質問「${f.title}」`, kind: "faq" });
      if (f.post_action === "transfer") return play(transferNode(), out);
      if (f.post_action === "goto_node" && f.target_node_id) return play(byId.get(f.target_node_id), out);
      out.push({ role: "judge", text: `回答のあと、カード「${node.name}」の反応待ちに戻ります`, tone: "keyword" });
      return { node, ended: false };
    };

    // 割り込みできない録音の途中に話した場合: 強制割込ルートだけその場で判定し、ほかは録音のあとで判定する
    if (whilePlaying && !node.allow_barge_in) {
      const forced = matchExit(said, node.exits, { forceOnly: true });
      if (forced) {
        out.push({ role: "judge", text: `録音を止めて判定: ルート「${forced.exit.label}」（強制割込のキーワード「${forced.word}」）`, tone: "keyword" });
        next = goExit(forced.exit);
      } else {
        out.push({ role: "judge", text: "録音の途中なので、流し終わってすぐ判定します", tone: "keyword" });
      }
    }

    if (!next) {
      const faq = matchFaq(said, faqs);
      const exit = faq ? null : matchExit(said, node.exits);
      if (faq) {
        out.push({ role: "judge", text: `よくある質問「${faq.faq.title}」（キーワード「${faq.word}」）`, tone: "keyword" });
        next = goFaq(faq.faq);
      } else if (exit) {
        out.push({ role: "judge", text: `ルート「${exit.exit.label}」（キーワード「${exit.word}」）`, tone: "keyword" });
        next = goExit(exit.exit);
      } else {
        setBusy(true);
        let res: { kind: "exit" | "faq"; id: string } | null = null;
        let note = "";
        try {
          const r = await fetch(`/api/scripts/${scriptId}/classify`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: said, aiLine: lastAiLine.current, exits: node.exits, faqs }),
          });
          const j = await r.json();
          res = j.result ?? null;
          note = j.note ?? j.error ?? "";
        } catch {
          note = "AI 判定に接続できませんでした";
        } finally {
          setBusy(false);
        }
        const f = res?.kind === "faq" ? faqs.find((x) => x.id === res.id) : undefined;
        const e = res?.kind === "exit" ? node.exits.find((x) => x.id === res.id) : undefined;
        if (f) {
          out.push({ role: "judge", text: `キーワードには当たらず、AI が「よくある質問「${f.title}」」と判定`, tone: "ai" });
          next = goFaq(f);
        } else if (e) {
          out.push({ role: "judge", text: `キーワードには当たらず、AI がルート「${e.label}」と判定`, tone: "ai" });
          next = goExit(e);
        } else {
          const fb = node.fallback_node_id ? byId.get(node.fallback_node_id) : null;
          out.push({
            role: "judge",
            text: `${note ? `${note}。` : ""}どれにも当てはまりません → ${fb ? `想定外の行き先「${fb.name}」へ` : "想定外の行き先が未設定のため、反応待ちのまま止まります"}`,
            tone: "none",
          });
          next = fb ? play(fb, out) : { node, ended: false };
        }
      }
    }

    setLines((l) => [...l, ...out]);
    setCurrent(next.node);
    setEnded(next.ended);
    setText("");
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="分岐をテスト"
      wide
      footer={
        <>
          <Button variant="outline" onClick={restart}>
            <RotateCcw className="h-4 w-4" />
            最初から
          </Button>
          <Button variant="outline" onClick={onClose}>
            閉じる
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-xs text-slate-500">
          お客様の返事を文字で入れると、通話中と同じ順番（よくある質問 → キーワード → AI → 想定外の行き先）で判定し、次に流れるカードを表示します。編集中の内容で試せます（音声は流れません・保存もされません）。
        </p>
        <div className="max-h-[50vh] space-y-2 overflow-y-auto rounded-md border bg-slate-50 p-3">
          {lines.map((l, i) =>
            l.role === "customer" ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[80%] rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200">
                  <div className="text-[11px] text-slate-500">お客様</div>
                  {l.text}
                </div>
              </div>
            ) : l.role === "ai" ? (
              <div key={i} className="flex">
                <div
                  className={cn(
                    "max-w-[80%] rounded-lg px-3 py-2",
                    l.kind === "transfer" ? "bg-amber-100" : l.kind === "hangup" ? "bg-slate-200" : l.kind === "faq" ? "bg-indigo-100" : "bg-emerald-100",
                  )}
                >
                  <div className="text-[11px] text-slate-600">
                    {l.kind === "faq" ? l.card : `カード「${l.card}」`}
                    {l.tag ? ` ・ 結果「${STATUS_LABELS[l.tag as keyof typeof STATUS_LABELS] ?? l.tag}」を記録` : ""}
                  </div>
                  {l.text}
                </div>
              </div>
            ) : (
              <div
                key={i}
                className={cn(
                  "text-center text-xs",
                  l.tone === "keyword" ? "text-sky-700" : l.tone === "ai" ? "text-violet-700" : l.tone === "end" ? "text-slate-700 font-semibold" : "text-rose-600",
                )}
              >
                {l.tone === "ai" ? "🤖 " : l.tone === "keyword" ? "🔑 " : l.tone === "end" ? "■ " : "⚠ "}
                {l.text}
              </div>
            ),
          )}
          {busy && <div className="text-center text-xs text-violet-700">🤖 AI が判定中…</div>}
          <div ref={bottom} />
        </div>

        {!ended && current ? (
          <>
            <div className="flex flex-wrap gap-1">
              {QUICK.map((q) => (
                <button key={q} type="button" className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-200" onClick={() => void send(q)} disabled={busy}>
                  {q}
                </button>
              ))}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void send(text);
              }}
            >
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="お客様の返事を入力（例: 料金はいくら？）" disabled={busy} autoFocus />
              <Button type="submit" disabled={busy || !text.trim()}>
                <Send className="h-4 w-4" />
                送る
              </Button>
            </form>
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <input type="checkbox" checked={whilePlaying} onChange={(e) => setWhilePlaying(e.target.checked)} />
              録音の途中にかぶせて話した場合で試す
            </label>
          </>
        ) : (
          <div className="text-center text-xs text-slate-500">テストはここで終わりです。「最初から」でやり直せます。</div>
        )}
      </div>
    </Dialog>
  );
}
