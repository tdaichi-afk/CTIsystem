"use client";
import * as React from "react";
import { Bot, Phone, Save } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button, Field, Input, Select, Sheet, Switch, Textarea, useToast } from "@/components/ui";
import { StatusBadge } from "./status-badge";
import { AudioPlayer } from "./audio-player";
import { TranscriptView } from "./transcript-view";
import { useTwilio } from "./twilio-provider";
import { AI_MODE_LABELS, CUSTOMER_STATUSES, END_REASON_LABELS, HANDOFF_LABELS, STATUS_LABELS } from "@/lib/constants";
import { formatAppointment, formatDateTime, formatDuration } from "@/lib/utils";
import type { CallRecord, Customer, Script } from "@/lib/types";

export function CustomerDrawer({
  customerId,
  onClose,
  onChanged,
}: {
  customerId: string | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const twilio = useTwilio();
  const [customer, setCustomer] = React.useState<Customer | null>(null);
  const [records, setRecords] = React.useState<CallRecord[]>([]);
  const [scripts, setScripts] = React.useState<Script[]>([]);
  const [aiScriptId, setAiScriptId] = React.useState("");
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [calling, setCalling] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!customerId) return;
    const sb = getBrowserSupabase();
    const [{ data: c }, { data: r }, { data: s }] = await Promise.all([
      sb.from("customers").select("*").eq("id", customerId).single(),
      sb.from("call_records").select("*").eq("customer_id", customerId).order("started_at", { ascending: false }).limit(100),
      sb.from("scripts").select("id,name").eq("status", "published").order("created_at", { ascending: false }),
    ]);
    setCustomer(c as Customer);
    setRecords((r ?? []) as CallRecord[]);
    setScripts((s ?? []) as Script[]);
  }, [customerId]);

  React.useEffect(() => {
    setCustomer(null);
    setRecords([]);
    void load();
  }, [load]);

  async function save() {
    if (!customer) return;
    const { error } = await getBrowserSupabase()
      .from("customers")
      .update({
        company_name: customer.company_name,
        contact_name: customer.contact_name,
        memo: customer.memo,
        latest_status: customer.latest_status,
        next_call_scheduled_at: customer.next_call_scheduled_at,
        is_blacklisted: customer.is_blacklisted,
      })
      .eq("id", customer.id);
    if (error) return toast(error.message, "error");
    toast("保存しました", "success");
    onChanged?.();
  }

  async function call(mode: "human_direct" | "ai_hybrid") {
    if (!customer) return;
    if (mode === "ai_hybrid" && !aiScriptId) return toast("AI架電に使うスクリプトを選択してください", "error");
    setCalling(true);
    try {
      const res = await fetch("/api/twilio/direct-call-customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerId: customer.id, mode, scriptId: aiScriptId || undefined }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? "発信に失敗しました");
      if (j.via === "browser") {
        await twilio.connectOutbound(j.recordId);
        toast(`${customer.company_name || customer.phone_number} へ発信中…`);
      } else {
        toast("AI架電を開始しました。オペレーター画面で状況を確認できます。", "success");
      }
      setTimeout(load, 1500);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setCalling(false);
    }
  }

  const upd = <K extends keyof Customer>(k: K, v: Customer[K]) => setCustomer((c) => (c ? { ...c, [k]: v } : c));

  return (
    <Sheet
      open={!!customerId}
      onClose={onClose}
      title={
        customer ? (
          <span>
            {customer.company_name || "（会社名なし）"} <span className="ml-2 font-mono text-sm text-slate-500">{customer.phone_number}</span>
          </span>
        ) : (
          "読み込み中…"
        )
      }
    >
      {customer && (
        <div className="space-y-6">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
            <Button
              size="lg"
              variant="success"
              className="w-full"
              disabled={calling || customer.is_blacklisted || twilio.callStatus !== "none"}
              onClick={() => call("human_direct")}
            >
              <Phone className="h-5 w-5" />
              📞 今すぐ直接電話をかける（AIなし）
            </Button>
            <div className="mt-3 flex gap-2">
              <Select value={aiScriptId} onChange={(e) => setAiScriptId(e.target.value)}>
                <option value="">AI架電用スクリプトを選択…</option>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <Button variant="outline" disabled={calling || customer.is_blacklisted} onClick={() => call("ai_hybrid")}>
                <Bot className="h-4 w-4" />
                AIで架電
              </Button>
            </div>
            {customer.is_blacklisted && <p className="mt-2 text-xs text-rose-600">ブラックリスト登録中のため発信できません</p>}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="会社名">
              <Input value={customer.company_name} onChange={(e) => upd("company_name", e.target.value)} />
            </Field>
            <Field label="担当者">
              <Input value={customer.contact_name} onChange={(e) => upd("contact_name", e.target.value)} />
            </Field>
            <Field label="最新ステータス">
              <Select value={customer.latest_status} onChange={(e) => upd("latest_status", e.target.value as Customer["latest_status"])}>
                {CUSTOMER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="次回架電予定">
              <Input
                type="datetime-local"
                value={customer.next_call_scheduled_at ? toLocalInput(customer.next_call_scheduled_at) : ""}
                onChange={(e) => upd("next_call_scheduled_at", e.target.value ? new Date(e.target.value).toISOString() : null)}
              />
            </Field>
            <div className="col-span-2">
              <Field label="メモ">
                <Textarea rows={4} value={customer.memo} onChange={(e) => upd("memo", e.target.value)} />
              </Field>
            </div>
            {Object.keys(customer.custom_fields ?? {}).length > 0 && (
              <div className="col-span-2 rounded-md bg-slate-50 p-3 text-xs">
                {Object.entries(customer.custom_fields).map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <span className="w-24 shrink-0 text-slate-500">{k}</span>
                    <span className="break-all">{String(v)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="col-span-2 flex items-center justify-between">
              <Switch checked={customer.is_blacklisted} onChange={(v) => upd("is_blacklisted", v)} label="ブラックリスト（今後発信しない）" />
              <Button onClick={save}>
                <Save className="h-4 w-4" />
                保存
              </Button>
            </div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold">
              通話履歴 <span className="text-sm font-normal text-slate-500">（{customer.call_count}回架電）</span>
            </h3>
            <div className="space-y-2">
              {records.length === 0 && <p className="text-sm text-slate-400">通話履歴はありません</p>}
              {records.map((r) => (
                <div key={r.id} className="rounded-md border border-slate-200">
                  <button
                    className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50"
                    onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                  >
                    <span className="w-36">{formatDateTime(r.started_at)}</span>
                    <span className="text-xs text-slate-500">{AI_MODE_LABELS[r.ai_mode]}</span>
                    <span className="text-xs text-slate-500">{r.ended_at ? END_REASON_LABELS[r.end_reason ?? ""] ?? "" : "通話中"}</span>
                    <span className="text-xs text-slate-500">{formatDuration(r.duration_sec)}</span>
                    <span className="ml-auto">
                      <StatusBadge status={r.result_status} />
                    </span>
                  </button>
                  {expanded === r.id && (
                    <div className="space-y-3 border-t bg-slate-50 p-3">
                      <div className="text-xs text-slate-500">引き継ぎ: {HANDOFF_LABELS[r.handoff_status]}</div>
                      <AudioPlayer storageRef={r.recording_url} />
                      {(r.appointment_at || r.appointment_note) && (
                        <div className="rounded-md bg-emerald-50 p-2 text-sm text-emerald-900">
                          <div className="mb-1 text-xs font-semibold text-emerald-700">商談日時（通話から自動で読み取り）</div>
                          {formatAppointment(r.appointment_at, r.appointment_note)}
                        </div>
                      )}
                      {r.ai_summary && (
                        <div className="whitespace-pre-wrap rounded-md bg-white p-2 text-sm">
                          <div className="mb-1 text-xs font-semibold text-slate-500">AI要約</div>
                          {r.ai_summary}
                        </div>
                      )}
                      {r.operator_memo && (
                        <div className="rounded-md bg-white p-2 text-sm">
                          <div className="mb-1 text-xs font-semibold text-slate-500">オペレーターメモ</div>
                          {r.operator_memo}
                        </div>
                      )}
                      <TranscriptView entries={r.transcript_full ?? []} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
