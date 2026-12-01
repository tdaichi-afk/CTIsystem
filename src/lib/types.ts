import type { CustomerStatus, ResultStatus } from "./constants";

export type AiMode = "ai_hybrid" | "human_direct";

export interface AppUser {
  id: string;
  email: string;
  name: string;
  role: "admin" | "operator";
  max_channels: number;
  is_checked_in: boolean;
  status: "idle" | "ringing" | "talking" | "offline";
  active_session_token: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface OperatorGroup {
  id: string;
  name: string;
  ring_mode: "round_robin" | "ring_all";
  created_at: string;
}

export interface Customer {
  id: string;
  phone_number: string;
  company_name: string;
  contact_name: string;
  custom_fields: Record<string, string>;
  latest_status: CustomerStatus;
  call_count: number;
  last_called_at: string | null;
  next_call_scheduled_at: string | null;
  memo: string;
  is_blacklisted: boolean;
  created_at: string;
  updated_at: string;
}

export interface ScriptExit {
  id: string;
  priority: number;
  label: string;
  keywords: string[];
  exclude_keywords: string[];
  force_interrupt: boolean;
  target_node_id: string | null;
}

export interface Script {
  id: string;
  name: string;
  industry: string;
  call_type: "individual" | "group";
  status: "draft" | "published";
  initial_node_id: string | null;
  default_voice_id: string | null;
  voice_settings: { speed: number; stability: number; similarity_boost: number };
  settings: {
    ring_timeout_sec: number;
    max_total_sec: number;
    max_ai_sec: number;
    max_operator_sec: number;
    no_response_timeout_sec: number;
    max_timeout_retries: number;
  };
  created_at: string;
}

export interface ScriptNode {
  id: string;
  script_id: string;
  node_type: "play_audio" | "transfer" | "hangup";
  name: string;
  transcript_text: string;
  audio_url: string | null;
  mulaw_base64_cache?: string | null;
  allow_barge_in: boolean;
  append_hold_audio: boolean;
  auto_tag: string | null;
  position_x: number;
  position_y: number;
  exits: ScriptExit[];
  fallback_node_id: string | null;
  created_at?: string;
}

export interface ScriptFaq {
  id: string;
  script_id: string;
  title: string;
  keywords: string[];
  transcript_text: string;
  audio_url: string | null;
  mulaw_base64_cache?: string | null;
  post_action: "return_previous" | "transfer" | "goto_node";
  target_node_id: string | null;
}

export interface CallTask {
  id: string;
  name: string;
  ai_mode: AiMode;
  script_id: string | null;
  enable_live_transcription: boolean;
  caller_id_number: string | null;
  carrier_mode: "byoc_sip" | "twilio_pstn";
  ring_timeout_sec: number;
  call_mode: "individual" | "group";
  owner_user_id: string | null;
  operator_group_id: string | null;
  concurrent_channels: number;
  status: "draft" | "running" | "paused" | "archived";
  start_at: string | null;
  end_at: string | null;
  list_id?: string | null;
  created_at: string;
}

export interface CallList {
  id: string;
  name: string;
  created_by: string | null;
  created_at: string;
}

export interface TranscriptEntry {
  role: "ai" | "customer" | "operator" | "system";
  text: string;
  at: string;
  node_id?: string;
}

export interface CallRecord {
  id: string;
  task_id: string | null;
  lead_id: string | null;
  customer_id: string;
  script_id: string | null;
  ai_mode: AiMode;
  twilio_call_sid: string | null;
  phone_number: string;
  company_name: string;
  assigned_operator_id: string | null;
  carrier_mode: string | null;
  connection_status: "connected" | "unconnected" | "not_called";
  end_reason: string | null;
  handoff_status: string;
  result_status: ResultStatus | null;
  follow_up_status: "unfollowed" | "followed";
  duration_sec: number;
  operator_talk_sec: number;
  estimated_cost_jpy: number;
  recording_url: string | null;
  transcript_full: TranscriptEntry[];
  ai_summary: string | null;
  operator_memo: string | null;
  started_at: string;
  ended_at: string | null;
  /** アポの商談日時（終話後に文字起こしから AI が読み取る） */
  appointment_at?: string | null;
  appointment_note?: string | null;
}

/* ------------------------------------------------------------------ */
/* AIスクリプトブラッシュアップ                                           */
/* ------------------------------------------------------------------ */

export type BrushupProposalKind = "add_faq" | "add_route" | "add_rebuttal" | "add_keywords" | "edit_text";
export type BrushupNext = "return_previous" | "transfer" | "hangup" | "goto_node" | "new_card";

/** AI が出した改善案1件（id 類はサーバーで実際の UUID に置き換え済み。見つからないものは null） */
export interface BrushupProposal {
  kind: BrushupProposalKind;
  title: string;
  reason: string;
  evidence_count: number;
  examples: string[];
  expected_effect: string;
  needs_fact_check: boolean;
  node_id: string | null;
  exit_id: string | null;
  faq_id: string | null;
  label: string | null;
  keywords: string[];
  text: string | null;
  next: BrushupNext | null;
  target_node_id: string | null;
  new_card_name: string | null;
  /** 新しいカードの仮の名前（NEW1 など）。後の改善案の node_key / target_key から参照する */
  new_card_key: string | null;
  /** 対象カード・行き先カードが、この結果の中で新しく作るカードのとき（NEW1 など） */
  node_key: string | null;
  target_key: string | null;
  new_card_type: "play_audio" | "hangup" | null;
  /** 新しいカードに来たら付けるステータス（日程確定カードなら appointment） */
  new_card_tag: "appointment" | "callback" | "send_materials" | "absent" | "ng" | null;
  /** true: 元のカードと同じ反応ルートを引き継ぐ（切り返し向け）／ false: ルートなし・想定外はオペレーターへ（アポ獲得の流れ向け） */
  new_card_inherit: boolean;
}

export interface BrushupResult {
  summary: string;
  findings: { title: string; detail: string }[];
  proposals: BrushupProposal[];
}

export interface BrushupStats {
  days: number;
  total_calls: number;
  analyzed_calls: number;
  appointments: number;
  transferred: number;
  transfer_failed: number;
  hung_up_during_ai: number;
}

export interface BrushupRun {
  id: string;
  script_id: string;
  status: "running" | "done" | "failed";
  params: { days?: number };
  stats: Partial<BrushupStats>;
  result: BrushupResult | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}
