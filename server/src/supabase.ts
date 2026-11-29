import { createClient } from "@supabase/supabase-js";
import { env } from "./env.js";

export const db = createClient(env.supabaseUrl, env.supabaseServiceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export interface TranscriptEntry {
  role: "ai" | "customer" | "operator" | "system";
  text: string;
  at: string;
  node_id?: string;
}

export async function appendTranscript(recordId: string, entry: Omit<TranscriptEntry, "at">) {
  const { error } = await db.rpc("append_transcript", {
    p_record_id: recordId,
    p_entry: { ...entry, at: new Date().toISOString() },
  });
  if (error) console.error("[transcript] append failed", error.message);
}
