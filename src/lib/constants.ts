export const CUSTOMER_STATUSES = [
  "uncalled",
  "no_answer",
  "absent",
  "send_materials",
  "callback",
  "appointment",
  "ng",
] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const RESULT_STATUSES = ["no_answer", "absent", "send_materials", "callback", "appointment", "ng"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export const STATUS_LABELS: Record<CustomerStatus, string> = {
  uncalled: "未架電",
  no_answer: "不在・留守電",
  absent: "担当者不在",
  send_materials: "資料送付",
  callback: "後日再架電",
  appointment: "アポ獲得",
  ng: "NG",
};

export const STATUS_COLORS: Record<CustomerStatus, string> = {
  uncalled: "bg-slate-100 text-slate-700",
  no_answer: "bg-zinc-200 text-zinc-700",
  absent: "bg-amber-100 text-amber-800",
  send_materials: "bg-sky-100 text-sky-800",
  callback: "bg-violet-100 text-violet-800",
  appointment: "bg-emerald-100 text-emerald-800",
  ng: "bg-rose-100 text-rose-800",
};

export const AI_MODE_LABELS = {
  ai_hybrid: "🤖 AIハイブリッド",
  human_direct: "🎧 人間のみ直接",
} as const;

export const END_REASON_LABELS: Record<string, string> = {
  normal: "通常終了",
  no_answer_timeout: "未応答タイムアウト",
  invalid_number: "無効番号・発信失敗",
  robot: "留守電（ロボット）",
  customer_hangup: "相手が切断",
};

export const HANDOFF_LABELS: Record<string, string> = {
  not_triggered: "引き継ぎなし",
  triggered_unanswered: "引き継ぎ待ち",
  transferred: "有人切替済み",
  transfer_failed: "引き継ぎ失敗",
  direct_connected: "直接接続",
};

export const CONNECTION_LABELS: Record<string, string> = {
  connected: "接続",
  unconnected: "未接続",
  not_called: "未発信",
};

export const TASK_STATUS_LABELS: Record<string, string> = {
  draft: "下書き",
  running: "発信中",
  paused: "一時停止",
  archived: "アーカイブ",
};

export const LEAD_STATUS_LABELS: Record<string, string> = {
  pending: "未発信",
  calling: "発信中",
  connected: "接続",
  unconnected: "未接続",
  blacklisted: "除外",
};

export const NODE_TYPE_LABELS = {
  play_audio: "音声再生カード",
  transfer: "オペレーターへ代電カード",
  hangup: "終話カード",
} as const;

export const DEFAULT_SCRIPT_SETTINGS = {
  ring_timeout_sec: 14,
  max_total_sec: 600,
  max_ai_sec: 200,
  max_operator_sec: 400,
  no_response_timeout_sec: 6,
  max_timeout_retries: 2,
};

export const DEFAULT_VOICE_SETTINGS = { speed: 1.05, stability: 0.5, similarity_boost: 0.75 };
