import type { ScriptExit, ScriptNode } from "./types";

export function newId(): string {
  return crypto.randomUUID();
}

/** 新しい音声再生カードの反応ルート（初期値） */
export function defaultExits(): ScriptExit[] {
  return [
    { id: newId(), priority: 1, label: "お断り", keywords: ["結構です", "必要ない", "間に合って", "興味ない", "興味がない", "いらない", "お断り"], exclude_keywords: [], force_interrupt: false, target_node_id: null },
    { id: newId(), priority: 2, label: "担当者不在", keywords: ["不在", "席を外して", "外出", "おりません", "いません", "出ております", "会議中", "休み"], exclude_keywords: [], force_interrupt: false, target_node_id: null },
    { id: newId(), priority: 3, label: "興味あり", keywords: ["詳しく", "はい", "聞きたい", "興味", "教えて", "お願いします"], exclude_keywords: ["興味ない", "興味がない"], force_interrupt: false, target_node_id: null },
    { id: newId(), priority: 4, label: "よくある質問", keywords: [], exclude_keywords: [], force_interrupt: false, target_node_id: null },
  ];
}

export function makeNode(scriptId: string, type: ScriptNode["node_type"], x: number, y: number): ScriptNode {
  const presets = {
    play_audio: { name: "音声再生", text: "" },
    transfer: { name: "オペレーターへ代電", text: "ありがとうございます。それでは担当の者に代わりますので、少々お待ちください。" },
    hangup: { name: "終話", text: "承知いたしました。お忙しいところ失礼いたしました。" },
  } as const;
  return {
    id: newId(),
    script_id: scriptId,
    node_type: type,
    name: presets[type].name,
    transcript_text: presets[type].text,
    audio_url: null,
    allow_barge_in: type === "play_audio",
    append_hold_audio: type === "transfer",
    auto_tag: type === "hangup" ? null : null,
    position_x: x,
    position_y: y,
    exits: type === "play_audio" ? defaultExits() : [],
    fallback_node_id: null,
  };
}
