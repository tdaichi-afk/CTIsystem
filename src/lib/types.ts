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
  usage_fee_jpy: number | null;
  recording_url: string | null;
  transcript_full: TranscriptEntry[];
  ai_summary: string | null;
  operator_memo: string | null;
  started_at: string;
  ended_at: string | null;
}
