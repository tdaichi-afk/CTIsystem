"use client";
import * as React from "react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button, Dialog, Field, Input, Select, Switch, useToast } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { CallTask, OperatorGroup, Script } from "@/lib/types";
import { useTwilio } from "./twilio-provider";

export type TaskSource =
  | { kind: "new" }
  | { kind: "customers"; customerIds?: string[]; customerFilters?: Record<string, unknown>; count: number }
  | { kind: "records"; recordFilters: Record<string, unknown>; count: number };

/** 発信タスク作成モーダル（新規 / 顧客管理からの再架電 / 通話履歴からの再架電） */
export function CreateTaskDialog({
  open,
  onClose,
  source,
  onCreated,
  defaultName,
}: {
  open: boolean;
  onClose: () => void;
  source: TaskSource;
  onCreated: (task: CallTask) => void;
  defaultName?: string;
}) {
  const toast = useToast();
  const { user } = useTwilio();
  const [scripts, setScripts] = React.useState<Script[]>([]);
  const [groups, setGroups] = React.useState<OperatorGroup[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [form, setForm] = React.useState({
    name: "",
    aiMode: "ai_hybrid" as "ai_hybrid" | "human_direct",
    scriptId: "",
    enableLiveTranscription: true,
    carrierMode: "twilio_pstn" as "byoc_sip" | "twilio_pstn",
    ringTimeoutSec: 14,
    callMode: "individual" as "individual" | "group",
    operatorGroupId: "",
    concurrentChannels: 3,
    callerIdNumber: "",
    startAt: "",
    endAt: "",
  });

  React.useEffect(() => {
    if (!open) return;
    const sb = getBrowserSupabase();
    void sb.from("scripts").select("*").eq("status", "published").order("created_at", { ascending: false }).then(({ data }) => setScripts((data ?? []) as Script[]));
    void sb.from("operator_groups").select("*").order("name").then(({ data }) => setGroups((data ?? []) as OperatorGroup[]));
    const stamp = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" }).format(new Date());
    setForm((f) => ({
      ...f,
      name: defaultName ?? (source.kind === "new" ? `${stamp} 新規リスト` : `${stamp} 再架電`),
      // 再架電は人間直接をおすすめ
      aiMode: source.kind === "new" ? "ai_hybrid" : "human_direct",
      concurrentChannels: source.kind === "new" ? 3 : 1,
    }));
  }, [open, source.kind, defaultName]);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function submit() {
    if (!form.name.trim()) return toast("タスク名を入力してください", "error");
    if (form.aiMode === "ai_hybrid" && !form.scriptId) return toast("AIハイブリッド架電ではスクリプトを選択してください", "error");
    if (form.callMode === "group" && !form.operatorGroupId) return toast("グループ発信ではオペレーターグループを選択してください", "error");
    setSaving(true);
    try {
      if (source.kind === "new") {
        const { data, error } = await getBrowserSupabase()
          .from("call_tasks")
          .insert({
            name: form.name.trim(),
            ai_mode: form.aiMode,
            script_id: form.aiMode === "ai_hybrid" ? form.scriptId : null,
            enable_live_transcription: form.enableLiveTranscription,
            carrier_mode: form.carrierMode,
            ring_timeout_sec: form.ringTimeoutSec,
            call_mode: form.callMode,
            owner_user_id: user.id,
            operator_group_id: form.callMode === "group" ? form.operatorGroupId : null,
            concurrent_channels: form.concurrentChannels,
            caller_id_number: form.callerIdNumber || null,
            start_at: form.startAt ? new Date(form.startAt).toISOString() : null,
            end_at: form.endAt ? new Date(form.endAt).toISOString() : null,
            status: "paused",
          })
          .select("*")
          .single();
        if (error) throw new Error(error.message);
        toast("タスクを作成しました。CSVをアップロードしてください。", "success");
        onCreated(data as CallTask);
      } else {
        const res = await fetch("/api/tasks/create-from-filter", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: form.name.trim(),
            aiMode: form.aiMode,
            scriptId: form.scriptId || null,
            enableLiveTranscription: form.enableLiveTranscription,
            carrierMode: form.carrierMode,
            ringTimeoutSec: form.ringTimeoutSec,
            callMode: form.callMode,
            operatorGroupId: form.operatorGroupId || null,
            concurrentChannels: form.concurrentChannels,
            callerIdNumber: form.callerIdNumber || null,
            ...(source.kind === "customers"
              ? { customerIds: source.customerIds, customerFilters: source.customerFilters }
              : { recordFilters: source.recordFilters }),
          }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error ?? "作成に失敗しました");
        toast(`再架電タスクを作成しました（${j.leadCount}件${j.excluded ? `・除外${j.excluded}件` : ""}）`, "success");
        onCreated(j.task as CallTask);
      }
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSaving(false);
    }
  }

  const title =
    source.kind === "new" ? "発信タスクを作成" : `再架電タスクを作成（対象 ${source.count.toLocaleString()} 件）`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? "作成中…" : "タスクを作成"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="タスク名">
          <Input value={form.name} onChange={(e) => set("name", e.target.value)} />
        </Field>

        <div>
          <div className="mb-2 text-xs font-medium text-slate-600">架電モード</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              {
                v: "ai_hybrid" as const,
                title: "🤖 AIハイブリッド架電",
                desc: "録音音声のAI分岐で受付突破・不在判定。興味ありの相手だけ「📞 電話を代わる」で有人対応。",
              },
              {
                v: "human_direct" as const,
                title: "🎧 人間のみ直接架電［AIなし］",
                desc: "相手が出た瞬間に空きオペレーターへ直結。AI音声・意図判定の費用ゼロ。再架電におすすめ。",
              },
            ].map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => set("aiMode", o.v)}
                className={cn(
                  "rounded-lg border-2 p-3 text-left transition",
                  form.aiMode === o.v ? "border-slate-900 bg-slate-50" : "border-slate-200 hover:border-slate-400",
                )}
              >
                <div className="font-semibold">{o.title}</div>
                <div className="mt-1 text-xs text-slate-500">{o.desc}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {form.aiMode === "ai_hybrid" ? (
            <Field label="トークスクリプト（必須）">
              <Select value={form.scriptId} onChange={(e) => set("scriptId", e.target.value)}>
                <option value="">選択してください</option>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <div className="flex items-end">
              <Switch
                checked={form.enableLiveTranscription}
                onChange={(v) => set("enableLiveTranscription", v)}
                label="通話中のリアルタイム文字起こし＆終話後AI要約"
              />
            </div>
          )}
          <Field label="回線モード">
            <Select value={form.carrierMode} onChange={(e) => set("carrierMode", e.target.value as typeof form.carrierMode)}>
              <option value="twilio_pstn">通常 Twilio 回線</option>
              <option value="byoc_sip">BYOC 国内IP回線（SIPトランク）</option>
            </Select>
          </Field>
          <Field label="発信タイムアウト（秒）" hint="この秒数で出なければ自動で切断し「不在」にします">
            <Input type="number" min={5} max={60} value={form.ringTimeoutSec} onChange={(e) => set("ringTimeoutSec", Number(e.target.value))} />
          </Field>
          <Field label="同時発信チャンネル数">
            <Input type="number" min={1} max={50} value={form.concurrentChannels} onChange={(e) => set("concurrentChannels", Number(e.target.value))} />
          </Field>
          <Field label="発信方式">
            <Select value={form.callMode} onChange={(e) => set("callMode", e.target.value as typeof form.callMode)}>
              <option value="individual">1人用（自分が対応）</option>
              <option value="group">複数人用（グループ・空きオペレーター自動割当）</option>
            </Select>
          </Field>
          {form.callMode === "group" && (
            <Field label="オペレーターグループ">
              <Select value={form.operatorGroupId} onChange={(e) => set("operatorGroupId", e.target.value)}>
                <option value="">選択してください</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}（{g.ring_mode === "ring_all" ? "一斉着信" : "順番着信"}）
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="発信者番号（任意）" hint="未入力なら既定の Twilio 番号">
            <Input value={form.callerIdNumber} onChange={(e) => set("callerIdNumber", e.target.value)} placeholder="+8150..." />
          </Field>
          {source.kind === "new" && (
            <>
              <Field label="開始日時（任意）">
                <Input type="datetime-local" value={form.startAt} onChange={(e) => set("startAt", e.target.value)} />
              </Field>
              <Field label="終了日時（任意）">
                <Input type="datetime-local" value={form.endAt} onChange={(e) => set("endAt", e.target.value)} />
              </Field>
            </>
          )}
        </div>
        <p className="text-xs text-slate-500">作成後は「一時停止」状態です。タスク画面で「開始」を押すと発信が始まります。</p>
      </div>
    </Dialog>
  );
}
