import { makeNode, newId } from "./script-defaults";
import type { BrushupProposal, ScriptExit, ScriptFaq, ScriptNode } from "./types";

/**
 * AIスクリプトブラッシュアップの改善案を、編集中のスクリプト（画面上の状態）に反映する。
 * DB には書かない。反映後に管理者が内容を確認して「保存」→「音声を一括作成」する。
 */

export interface ScriptState {
  scriptId: string;
  nodes: ScriptNode[];
  faqs: ScriptFaq[];
}

export interface ApplyResult extends ScriptState {
  /** セリフが変わった（音声を作り直す必要がある）カード・質問の id */
  staleIds: string[];
  applied: number;
  skipped: { title: string; reason: string }[];
  /** 新しく作ったカード（画面で選択するため） */
  createdNodeIds: string[];
}

/** 反映できない改善案なら理由を返す（画面のチェックボックスを無効にするのにも使う） */
export function proposalProblem(p: BrushupProposal, s: Pick<ScriptState, "nodes" | "faqs">): string | null {
  const node = p.node_id ? s.nodes.find((n) => n.id === p.node_id) : undefined;
  const faq = p.faq_id ? s.faqs.find((f) => f.id === p.faq_id) : undefined;
  switch (p.kind) {
    case "add_faq":
      if (!p.text) return "回答のセリフがありません";
      if (!p.keywords.length) return "キーワードがありません";
      if (p.next === "goto_node" && !s.nodes.some((n) => n.id === p.target_node_id)) return "行き先のカードが見つかりません";
      return null;
    case "add_route":
      if (!node) return "対象のカードが見つかりません";
      if (node.node_type !== "play_audio") return "音声再生カード以外には反応ルートを追加できません";
      if (!p.keywords.length) return "キーワードがありません";
      if (p.next === "new_card" && !p.text) return "新しいカードのセリフがありません";
      if (p.next === "goto_node" && !s.nodes.some((n) => n.id === p.target_node_id)) return "行き先のカードが見つかりません";
      if (!p.next || p.next === "return_previous") return "行き先がありません";
      return null;
    case "add_keywords":
      if (!p.keywords.length) return "キーワードがありません";
      if (p.exit_id) return node?.exits.some((e) => e.id === p.exit_id) ? null : "対象の反応ルートが見つかりません";
      if (p.faq_id) return faq ? null : "対象のよくある質問が見つかりません";
      return "対象がありません";
    case "edit_text":
      if (!p.text) return "書き換え後のセリフがありません";
      if (p.faq_id) return faq ? null : "対象のよくある質問が見つかりません";
      return node ? null : "対象のカードが見つかりません";
  }
  return "種類が分かりません";
}

const mergeWords = (a: string[], b: string[]) => [...new Set([...(a ?? []), ...b.map((w) => w.trim()).filter(Boolean)])];

export function applyProposals(state: ScriptState, proposals: BrushupProposal[]): ApplyResult {
  let nodes = state.nodes.map((n) => ({ ...n, exits: [...(n.exits ?? [])] }));
  let faqs = state.faqs.map((f) => ({ ...f, keywords: [...(f.keywords ?? [])] }));
  const stale = new Set<string>();
  const created: string[] = [];
  const skipped: ApplyResult["skipped"] = [];
  let applied = 0;
  const maxY = () => nodes.reduce((m, n) => Math.max(m, n.position_y), 0);

  /** 代電・終話カードを探し、なければ作る */
  const ensureCard = (type: "transfer" | "hangup", near?: ScriptNode): string => {
    const found = nodes.find((n) => n.node_type === type);
    if (found) return found.id;
    const n = makeNode(state.scriptId, type, (near?.position_x ?? 80) + 320, (near?.position_y ?? maxY()) + 260);
    nodes = [...nodes, n];
    stale.add(n.id);
    created.push(n.id);
    return n.id;
  };

  for (const p of proposals) {
    const problem = proposalProblem(p, { nodes, faqs });
    if (problem) {
      skipped.push({ title: p.title, reason: problem });
      continue;
    }
    const node = p.node_id ? nodes.find((n) => n.id === p.node_id) : undefined;

    if (p.kind === "add_faq") {
      let post: ScriptFaq["post_action"] = "return_previous";
      let target: string | null = null;
      if (p.next === "transfer") post = "transfer";
      else if (p.next === "goto_node") {
        post = "goto_node";
        target = p.target_node_id;
      } else if (p.next === "hangup") {
        post = "goto_node";
        target = ensureCard("hangup");
      }
      const f: ScriptFaq = {
        id: newId(),
        script_id: state.scriptId,
        title: p.label || p.title,
        keywords: mergeWords([], p.keywords),
        transcript_text: p.text!,
        audio_url: null,
        post_action: post,
        target_node_id: target,
      };
      faqs = [...faqs, f];
      stale.add(f.id);
    } else if (p.kind === "add_route" && node) {
      let target: string | null = null;
      if (p.next === "goto_node") target = p.target_node_id;
      else if (p.next === "transfer") target = ensureCard("transfer", node);
      else if (p.next === "hangup") target = ensureCard("hangup", node);
      else if (p.next === "new_card") {
        // 既存のカードと重ならないよう、いちばん下のカードのさらに下に置く
        const n = makeNode(state.scriptId, "play_audio", node.position_x, maxY() + 260);
        n.name = p.new_card_name || p.label || "AI提案のカード";
        n.transcript_text = p.text!;
        // 答えた後は、元のカードと同じ反応ルートで会話を続ける
        n.exits = node.exits.map((e) => ({ ...e, id: newId(), keywords: [...e.keywords], exclude_keywords: [...e.exclude_keywords] }));
        n.fallback_node_id = node.fallback_node_id;
        nodes = [...nodes, n];
        stale.add(n.id);
        created.push(n.id);
        target = n.id;
      }
      const exit: ScriptExit = {
        id: newId(),
        priority: node.exits.reduce((m, e) => Math.max(m, e.priority ?? 0), 0) + 1,
        label: p.label || p.title,
        keywords: mergeWords([], p.keywords),
        exclude_keywords: [],
        force_interrupt: false,
        target_node_id: target,
      };
      nodes = nodes.map((n) => (n.id === node.id ? { ...n, exits: [...n.exits, exit] } : n));
    } else if (p.kind === "add_keywords") {
      if (p.exit_id && node) {
        nodes = nodes.map((n) =>
          n.id === node.id ? { ...n, exits: n.exits.map((e) => (e.id === p.exit_id ? { ...e, keywords: mergeWords(e.keywords, p.keywords) } : e)) } : n,
        );
      } else if (p.faq_id) {
        faqs = faqs.map((f) => (f.id === p.faq_id ? { ...f, keywords: mergeWords(f.keywords, p.keywords) } : f));
      }
    } else if (p.kind === "edit_text") {
      if (p.faq_id) faqs = faqs.map((f) => (f.id === p.faq_id ? { ...f, transcript_text: p.text! } : f));
      else if (node) nodes = nodes.map((n) => (n.id === node.id ? { ...n, transcript_text: p.text! } : n));
      stale.add(p.faq_id ?? node!.id);
    }
    applied++;
  }
  return { scriptId: state.scriptId, nodes, faqs, staleIds: [...stale], applied, skipped, createdNodeIds: created };
}
