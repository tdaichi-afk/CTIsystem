"use client";
import * as React from "react";
import { AlertTriangle, Loader2, Sparkles } from "lucide-react";
import { Badge, Button, Dialog, Select } from "@/components/ui";
import { proposalProblem, type NewCardKeys } from "@/lib/brushup-apply";
import { cn } from "@/lib/utils";
import type { BrushupProposal, BrushupRun, ScriptFaq, ScriptNode } from "@/lib/types";

const KIND_LABEL: Record<BrushupProposal["kind"], { label: string; className: string }> = {
  add_faq: { label: "よくある質問を追加", className: "bg-indigo-100 text-indigo-800" },
  add_route: { label: "分岐を追加", className: "bg-emerald-100 text-emerald-800" },
  add_rebuttal: { label: "切り返しを追加", className: "bg-rose-100 text-rose-800" },
  add_keywords: { label: "キーワードを追加", className: "bg-sky-100 text-sky-800" },
  edit_text: { label: "セリフを修正", className: "bg-violet-100 text-violet-800" },
};

const NEXT_LABEL: Record<string, string> = {
  return_previous: "元のカードに戻る",
  transfer: "オペレーターへ代電",
  hangup: "終話",
  goto_node: "指定のカードへ",
  new_card: "新しいカード",
};

const POLL_MS = 5000;

export function BrushupDialog({
  open,
  onClose,
  scriptId,
  nodes,
  faqs,
  dirty,
  onSave,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  scriptId: string;
  nodes: ScriptNode[];
  faqs: ScriptFaq[];
  dirty: boolean;
  onSave: () => Promise<boolean>;
  onApply: (proposals: BrushupProposal[]) => void;
}) {
  const [run, setRun] = React.useState<BrushupRun | null>(null);
  const [setupHint, setSetupHint] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [days, setDays] = React.useState(60);
  const [checked, setChecked] = React.useState<Set<number>>(new Set());

  const fetchLatest = React.useCallback(async () => {
    const res = await fetch(`/api/scripts/${scriptId}/brushup`, { cache: "no-store" });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error ?? "分析結果を取得できません");
    setSetupHint(j.setup_required ?? null);
    return j.run as BrushupRun | null;
  }, [scriptId]);

  // 開いたときに最新の結果を読む
  React.useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    fetchLatest()
      .then(setRun)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [open, fetchLatest]);

  // 分析中は数秒ごとに確認する
  React.useEffect(() => {
    if (!open || run?.status !== "running") return;
    const t = setInterval(() => {
      fetchLatest()
        .then((r) => r && setRun(r))
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [open, run?.status, fetchLatest]);

  // 結果が出たら、反映できる改善案に最初からチェックを入れる
  const proposals = React.useMemo(() => (run?.status === "done" ? (run.result?.proposals ?? []) : []), [run]);
  // 前に並んでいる改善案が作るカード（NEW1 など）は「作る予定」として扱う
  const problems = React.useMemo(() => {
    const keys: NewCardKeys = new Map();
    return proposals.map((p) => {
      const r = proposalProblem(p, { nodes, faqs }, keys);
      if (p.new_card_key) keys.set(p.new_card_key, "");
      return r;
    });
  }, [proposals, nodes, faqs]);
  const newCardName = (key: string | null) => {
    const p = proposals.find((x) => x.new_card_key === key);
    return `「${p?.new_card_name ?? p?.label ?? key ?? ""}」（新しいカード）`;
  };
  const cardOf = (id: string | null, key: string | null) => (key && !id ? newCardName(key) : nodeName(id));
  React.useEffect(() => {
    setChecked(new Set(proposals.map((_, i) => i).filter((i) => !problems[i])));
    // 結果が変わったときだけ初期化する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.status]);

  async function start() {
    setError(null);
    if (dirty && !(await onSave())) return;
    setStarting(true);
    try {
      const res = await fetch(`/api/scripts/${scriptId}/brushup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      });
      const j = await res.json();
      if (!res.ok && res.status !== 409) throw new Error(j.error ?? "分析を開始できません");
      setRun(await fetchLatest());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  const nodeName = (id: string | null) => {
    const n = id ? nodes.find((x) => x.id === id) : undefined;
    return n ? `「${n.name || "無題"}」` : "（不明なカード）";
  };
  const exitName = (nodeId: string | null, exitId: string | null) =>
    nodes.find((n) => n.id === nodeId)?.exits.find((e) => e.id === exitId)?.label ?? "（不明なルート）";
  const faqName = (id: string | null) => faqs.find((f) => f.id === id)?.title ?? "（不明な質問）";

  function target(p: BrushupProposal): string {
    switch (p.kind) {
      case "add_faq":
        return `質問「${p.label ?? p.title}」→ 回答後: ${p.next === "goto_node" ? `カード${cardOf(p.target_node_id, p.target_key)}へ` : NEXT_LABEL[p.next ?? "return_previous"]}`;
      case "add_route":
        return `カード${cardOf(p.node_id, p.node_key)}${p.exit_id ? `のルート「${exitName(p.node_id, p.exit_id)}」の行き先を変更` : `に「${p.label ?? p.title}」`}→ ${
          p.next === "goto_node"
            ? `カード${cardOf(p.target_node_id, p.target_key)}`
            : p.next === "new_card"
              ? `新しい${p.new_card_type === "hangup" ? "終話" : ""}カード「${p.new_card_name ?? p.label ?? ""}」${p.new_card_tag === "appointment" ? "（アポとして記録）" : ""}`
              : (NEXT_LABEL[p.next ?? ""] ?? "")
        }`;
      case "add_rebuttal":
        return `カード${nodeName(p.node_id)}のお断りルート「${exitName(p.node_id, p.exit_id)}」に切り返しを1回入れる（もう一度断られたら元の行き先へ）`;
      case "add_keywords":
        return p.exit_id ? `カード${nodeName(p.node_id)}のルート「${exitName(p.node_id, p.exit_id)}」` : `よくある質問「${faqName(p.faq_id)}」`;
      case "edit_text":
        return p.faq_id ? `よくある質問「${faqName(p.faq_id)}」の回答` : `カード${cardOf(p.node_id, p.node_key)}のセリフ`;
    }
  }

  function apply() {
    const selected = proposals.filter((_, i) => checked.has(i));
    if (selected.length === 0) return;
    onApply(selected);
    onClose();
  }

  const stats = run?.stats;
  const running = run?.status === "running";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="AIスクリプトブラッシュアップ"
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            閉じる
          </Button>
          {run?.status === "done" && proposals.length > 0 && (
            <Button onClick={apply} disabled={checked.size === 0}>
              選んだ {checked.size} 件をスクリプトに反映
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">
          過去の通話の文字起こしを AI が読み、オペレーターが対応していた質問や、どの分岐にも当てはまらなかった反応を見つけて、録音で対応するための改善案を作ります。改善案はすぐには反映されません。選んで反映したあと、内容を確認して保存してください。
        </p>

        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-slate-50 px-3 py-2">
          <span className="text-slate-600">分析する通話</span>
          <Select className="w-32" value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={running || starting}>
            {[30, 60, 90, 180].map((d) => (
              <option key={d} value={d}>
                直近{d}日
              </option>
            ))}
          </Select>
          <Button onClick={start} disabled={running || starting || !!setupHint}>
            {running || starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {running ? "分析中…" : run ? "もう一度分析する" : "分析を始める"}
          </Button>
          {dirty && !running && <span className="text-xs text-amber-700">未保存の変更は、分析の前に保存します</span>}
        </div>

        {setupHint && <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">{setupHint}</div>}
        {error && <div className="rounded-md bg-rose-50 px-3 py-2 text-rose-700">{error}</div>}
        {loading && <div className="text-slate-400">読み込み中…</div>}

        {running && (
          <div className="flex items-center gap-2 rounded-md bg-indigo-50 px-3 py-3 text-indigo-800">
            <Loader2 className="h-4 w-4 animate-spin" />
            通話 {stats?.total_calls ?? "–"} 件を分析しています。数分かかります。この画面を閉じても分析は続きます。
          </div>
        )}

        {run?.status === "failed" && <div className="rounded-md bg-rose-50 px-3 py-2 text-rose-700">分析に失敗しました: {run.error}</div>}

        {run?.status === "done" && run.result && (
          <>
            <div className="text-xs text-slate-500">
              {new Date(run.finished_at ?? run.created_at).toLocaleString("ja-JP")} の分析 ／ 直近{stats?.days}日・通話 {stats?.analyzed_calls}/{stats?.total_calls} 件（アポ {stats?.appointments} ／ オペレーター対応 {stats?.transferred} ／ AI対応中に切断 {stats?.hung_up_during_ai}）
            </div>
            {run.result.summary && <div className="rounded-md border bg-white px-3 py-2 leading-relaxed">{run.result.summary}</div>}
            {run.result.findings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-slate-700">
                {run.result.findings.map((f, i) => (
                  <li key={i}>
                    <span className="font-semibold">{f.title}</span>：{f.detail}
                  </li>
                ))}
              </ul>
            )}

            <div className="font-semibold">改善案 {proposals.length} 件</div>
            {proposals.length === 0 && <div className="text-slate-500">今の通話記録からは、改善案は見つかりませんでした。</div>}
            <div className="space-y-2">
              {proposals.map((p, i) => {
                const problem = problems[i];
                const on = checked.has(i);
                return (
                  <label
                    key={i}
                    className={cn(
                      "block rounded-md border px-3 py-2",
                      problem ? "cursor-not-allowed bg-slate-50 opacity-70" : "cursor-pointer",
                      on && "border-indigo-400 bg-indigo-50/40",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={on}
                        disabled={!!problem}
                        onChange={(e) =>
                          setChecked((s) => {
                            const n = new Set(s);
                            if (e.target.checked) n.add(i);
                            else n.delete(i);
                            return n;
                          })
                        }
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge className={KIND_LABEL[p.kind].className}>{KIND_LABEL[p.kind].label}</Badge>
                          <span className="font-semibold">{p.title}</span>
                          <span className="text-xs text-slate-500">根拠 {p.evidence_count} 件</span>
                          {p.needs_fact_check && (
                            <Badge className="bg-amber-100 text-amber-800">
                              <AlertTriangle className="mr-0.5 inline h-3 w-3" />
                              要事実確認
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-slate-600">{target(p)}</div>
                        {p.keywords.length > 0 && <div className="text-xs text-slate-600">キーワード: {p.keywords.join("、")}</div>}
                        {p.text && <div className="rounded bg-white px-2 py-1 text-slate-800 ring-1 ring-slate-200">{p.text}</div>}
                        <div className="text-xs text-slate-600">{p.reason}</div>
                        {p.expected_effect && <div className="text-xs text-emerald-700">期待される効果: {p.expected_effect}</div>}
                        {p.examples.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {p.examples.map((ex, j) => (
                              <span key={j} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                「{ex}」
                              </span>
                            ))}
                          </div>
                        )}
                        {problem && <div className="text-xs text-rose-600">反映できません: {problem}</div>}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </>
        )}

        {!loading && !run && !setupHint && <div className="text-slate-500">まだ分析していません。「分析を始める」を押してください。</div>}
      </div>
    </Dialog>
  );
}
