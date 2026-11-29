"use client";
import * as React from "react";
import { Archive, Pause, Play, Plus, Trash2, Upload } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Dialog, Field, Input, PageHeader, Select, Table, useToast } from "@/components/ui";
import { CreateTaskDialog } from "@/components/create-task-dialog";
import { AI_MODE_LABELS, LEAD_STATUS_LABELS, TASK_STATUS_LABELS } from "@/lib/constants";
import { cn, formatDateTime } from "@/lib/utils";
import type { AppUser, CallTask, OperatorGroup, Script } from "@/lib/types";
import { useTwilio } from "@/components/twilio-provider";

type Stats = Record<string, Record<string, number>>;

export default function TasksPage() {
  const toast = useToast();
  const { user } = useTwilio();
  const isAdmin = user.role === "admin";
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [tasks, setTasks] = React.useState<CallTask[]>([]);
  const [stats, setStats] = React.useState<Stats>({});
  const [scripts, setScripts] = React.useState<Record<string, string>>({});
  const [groups, setGroups] = React.useState<OperatorGroup[]>([]);
  const [showArchived, setShowArchived] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [uploadTask, setUploadTask] = React.useState<CallTask | null>(null);
  const [editTask, setEditTask] = React.useState<CallTask | null>(null);

  const load = React.useCallback(async () => {
    const sb = getBrowserSupabase();
    let q = sb.from("call_tasks").select("*").order("created_at", { ascending: false });
    if (!showArchived) q = q.neq("status", "archived");
    const [{ data: t }, { data: s }, { data: sc }, { data: g }, { data: u }, { data: mg }] = await Promise.all([
      q,
      sb.rpc("task_lead_stats"),
      sb.from("scripts").select("id,name"),
      sb.from("operator_groups").select("*"),
      sb.from("users").select("*"),
      sb.from("operator_group_members").select("group_id").eq("user_id", user.id),
    ]);
    // オペレーターは自分に割り振られたタスク（1人用は担当者本人、グループは所属メンバー）のみ。DB の RLS でも同じ制限をかけている
    const myGroups = new Set(((mg ?? []) as { group_id: string }[]).map((x) => x.group_id));
    const all = (t ?? []) as CallTask[];
    setTasks(
      isAdmin
        ? all
        : all.filter((x) => (x.call_mode === "group" ? !!x.operator_group_id && myGroups.has(x.operator_group_id) : x.owner_user_id === user.id)),
    );
    setUsers((u ?? []) as AppUser[]);
    const st: Stats = {};
    for (const r of (s ?? []) as { task_id: string; call_status: string; cnt: number }[]) {
      st[r.task_id] ??= {};
      st[r.task_id][r.call_status] = Number(r.cnt);
    }
    setStats(st);
    setScripts(Object.fromEntries(((sc ?? []) as Script[]).map((x) => [x.id, x.name])));
    setGroups((g ?? []) as OperatorGroup[]);
  }, [showArchived, isAdmin, user.id]);

  React.useEffect(() => {
    void load();
    const timer = setInterval(load, 5000);
    const ch = getBrowserSupabase()
      .channel("tasks-page")
      .on("postgres_changes", { event: "*", schema: "public", table: "call_tasks" }, () => void load())
      .subscribe();
    return () => {
      clearInterval(timer);
      void getBrowserSupabase().removeChannel(ch);
    };
  }, [load]);

  async function setStatus(t: CallTask, status: CallTask["status"]) {
    if (status === "running") {
      const pending = stats[t.id]?.pending ?? 0;
      if (pending === 0) return toast(isAdmin ? "未発信のリードがありません。CSVをアップロードしてください。" : "未発信のリードがありません。", "error");
    }
    const { error } = await getBrowserSupabase().from("call_tasks").update({ status }).eq("id", t.id);
    if (error) return toast(error.message, "error");
    toast(`「${t.name}」を${TASK_STATUS_LABELS[status]}にしました`, "success");
    void load();
  }

  async function remove(t: CallTask) {
    if (!window.confirm(`タスク「${t.name}」とそのリストを削除します。通話履歴は残ります。よろしいですか？`)) return;
    const { error } = await getBrowserSupabase().from("call_tasks").delete().eq("id", t.id);
    if (error) return toast(error.message, "error");
    void load();
  }

  async function resetUnconnected(t: CallTask) {
    const { error } = await getBrowserSupabase()
      .from("task_leads")
      .update({ call_status: "pending" })
      .eq("task_id", t.id)
      .eq("call_status", "unconnected");
    if (error) return toast(error.message, "error");
    toast("未接続のリードを再発信待ちに戻しました", "success");
    void load();
  }

  return (
    <div>
      <PageHeader
        title={isAdmin ? "発信タスク＆リスト管理" : "発信タスク"}
        description={
          isAdmin
            ? "タスクごとに架電モード・回線・同時発信数を設定し、CSVリストを取り込んで発信します。"
            : "あなたに割り振られたタスクです。「開始」で発信が始まります。"
        }
        actions={
          isAdmin && (
          <>
            <label className="flex items-center gap-1 text-sm text-slate-600">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              アーカイブも表示
            </label>
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              タスクを作成
            </Button>
          </>
          )
        }
      />

      <Card>
        <Table>
          <thead>
            <tr>
              <th>タスク名</th>
              <th>モード</th>
              <th>回線・タイムアウト</th>
              <th>同時発信</th>
              <th>進捗</th>
              <th>状態</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => {
              const s = stats[t.id] ?? {};
              const total = Object.values(s).reduce((a, b) => a + b, 0);
              const done = (s.connected ?? 0) + (s.unconnected ?? 0) + (s.blacklisted ?? 0);
              return (
                <tr key={t.id}>
                  <td>
                    {isAdmin ? (
                      <button className="font-medium hover:underline" onClick={() => setEditTask(t)}>
                        {t.name}
                      </button>
                    ) : (
                      <span className="font-medium">{t.name}</span>
                    )}
                    <div className="text-xs text-slate-500">
                      {t.ai_mode === "ai_hybrid" ? `スクリプト: ${scripts[t.script_id ?? ""] ?? "—"}` : t.enable_live_transcription ? "文字起こしON" : "文字起こしOFF"}
                      {" ・ "}
                      {t.call_mode === "group"
                        ? `グループ: ${groups.find((g) => g.id === t.operator_group_id)?.name ?? "—"}`
                        : `担当: ${users.find((u) => u.id === t.owner_user_id)?.name ?? "—"}`}
                    </div>
                  </td>
                  <td className="text-xs">{AI_MODE_LABELS[t.ai_mode]}</td>
                  <td className="text-xs">
                    {t.carrier_mode === "byoc_sip" ? "BYOC 国内IP" : "通常 Twilio"} / {t.ring_timeout_sec}秒
                  </td>
                  <td className="text-xs">{t.concurrent_channels}ch</td>
                  <td className="min-w-48">
                    <div className="h-2 w-full overflow-hidden rounded bg-slate-100">
                      <div className="h-full bg-emerald-500" style={{ width: total ? `${(done / total) * 100}%` : "0%" }} />
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-slate-500">
                      {(["pending", "calling", "connected", "unconnected", "blacklisted"] as const).map((k) =>
                        s[k] ? (
                          <span key={k}>
                            {LEAD_STATUS_LABELS[k]} {s[k]}
                          </span>
                        ) : null,
                      )}
                      {total === 0 && <span>リスト未登録</span>}
                    </div>
                  </td>
                  <td>
                    <Badge
                      className={cn(
                        t.status === "running" ? "bg-emerald-100 text-emerald-800" : t.status === "archived" ? "bg-slate-200 text-slate-600" : "bg-amber-100 text-amber-800",
                      )}
                    >
                      {TASK_STATUS_LABELS[t.status]}
                    </Badge>
                  </td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {isAdmin && (
                        <Button size="sm" variant="outline" onClick={() => setUploadTask(t)} title="CSV取込">
                          <Upload className="h-3.5 w-3.5" />
                          CSV
                        </Button>
                      )}
                      {t.status === "running" ? (
                        <Button size="sm" variant="secondary" onClick={() => setStatus(t, "paused")}>
                          <Pause className="h-3.5 w-3.5" />
                          一時停止
                        </Button>
                      ) : (
                        <Button size="sm" variant="success" onClick={() => setStatus(t, "running")} disabled={t.status === "archived"}>
                          <Play className="h-3.5 w-3.5" />
                          開始
                        </Button>
                      )}
                      {(s.unconnected ?? 0) > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => resetUnconnected(t)} title="未接続を再発信">
                          未接続を再発信
                        </Button>
                      )}
                      {isAdmin &&
                        (t.status !== "archived" ? (
                          <Button size="sm" variant="ghost" onClick={() => setStatus(t, "archived")} title="アーカイブ">
                            <Archive className="h-3.5 w-3.5" />
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => remove(t)} title="削除">
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        ))}
                    </div>
                  </td>
                </tr>
              );
            })}
            {tasks.length === 0 && (
              <tr>
                <td colSpan={7} className="py-10 text-center text-slate-400">
                  {isAdmin ? "タスクはまだありません。「タスクを作成」から始めましょう。" : "割り振られたタスクはまだありません。"}
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </Card>

      <CreateTaskDialog
        open={creating}
        source={{ kind: "new" }}
        onClose={() => setCreating(false)}
        onCreated={(t) => {
          void load();
          setUploadTask(t);
        }}
      />
      <CsvUploadDialog task={uploadTask} onClose={() => setUploadTask(null)} onDone={load} />
      <EditTaskDialog task={editTask} groups={groups} onClose={() => setEditTask(null)} onSaved={load} />
    </div>
  );
}

function CsvUploadDialog({ task, onClose, onDone }: { task: CallTask | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [drag, setDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<Record<string, number> | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => setResult(null), [task]);

  async function upload(file: File) {
    if (!task) return;
    setBusy(true);
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`/api/tasks/${task.id}/import-csv`, { method: "POST", body: fd });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) return toast(j.error ?? "取込に失敗しました", "error");
    setResult(j);
    onDone();
  }

  return (
    <Dialog open={!!task} onClose={onClose} title={`CSV取込 — ${task?.name ?? ""}`}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void upload(f);
        }}
        onClick={() => inputRef.current?.click()}
        className={cn(
          "flex h-40 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed text-sm",
          drag ? "border-emerald-500 bg-emerald-50" : "border-slate-300 bg-slate-50",
        )}
      >
        <Upload className="mb-2 h-6 w-6 text-slate-400" />
        {busy ? "取込中…" : "ここに CSV をドラッグ＆ドロップ、またはクリックして選択"}
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = "";
          }}
        />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        必須列: 「電話番号」。任意: 「会社名」「担当者」。その他の列（HP・住所・備考など）は顧客のカスタム項目として保存されます。UTF-8 / Shift_JIS どちらも可。
        電話番号で顧客マスタに名寄せされ、ブラックリストの番号は自動で除外されます。
      </p>
      {result && (
        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-sm">
          {[
            ["登録", result.inserted],
            ["CSV行数", result.totalRows],
            ["番号不正", result.invalid],
            ["ファイル内重複", result.duplicatesInFile],
            ["ブラックリスト除外", result.blacklisted],
            ["登録済み", result.alreadyInTask],
          ].map(([k, v]) => (
            <div key={k} className="rounded-md bg-slate-50 p-2">
              <div className="text-lg font-bold">{Number(v).toLocaleString()}</div>
              <div className="text-xs text-slate-500">{k}</div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function EditTaskDialog({
  task,
  groups,
  onClose,
  onSaved,
}: {
  task: CallTask | null;
  groups: OperatorGroup[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [t, setT] = React.useState<CallTask | null>(task);
  React.useEffect(() => setT(task), [task]);
  if (!t) return null;
  const set = <K extends keyof CallTask>(k: K, v: CallTask[K]) => setT((x) => (x ? { ...x, [k]: v } : x));

  async function save() {
    if (!t) return;
    const { error } = await getBrowserSupabase()
      .from("call_tasks")
      .update({
        name: t.name,
        carrier_mode: t.carrier_mode,
        ring_timeout_sec: t.ring_timeout_sec,
        concurrent_channels: t.concurrent_channels,
        call_mode: t.call_mode,
        operator_group_id: t.call_mode === "group" ? t.operator_group_id : null,
        enable_live_transcription: t.enable_live_transcription,
        caller_id_number: t.caller_id_number || null,
      })
      .eq("id", t.id);
    if (error) return toast(error.message, "error");
    toast("保存しました", "success");
    onSaved();
    onClose();
  }

  return (
    <Dialog
      open={!!task}
      onClose={onClose}
      title="タスク設定"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            閉じる
          </Button>
          <Button onClick={save}>保存</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="タスク名">
          <Input value={t.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <div className="text-sm text-slate-600">
          架電モード: {AI_MODE_LABELS[t.ai_mode]}・作成日時 {formatDateTime(t.created_at)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="回線モード">
            <Select value={t.carrier_mode} onChange={(e) => set("carrier_mode", e.target.value as CallTask["carrier_mode"])}>
              <option value="twilio_pstn">通常 Twilio 回線</option>
              <option value="byoc_sip">BYOC 国内IP回線</option>
            </Select>
          </Field>
          <Field label="発信タイムアウト（秒）">
            <Input type="number" value={t.ring_timeout_sec} onChange={(e) => set("ring_timeout_sec", Number(e.target.value))} />
          </Field>
          <Field label="同時発信チャンネル数">
            <Input type="number" value={t.concurrent_channels} onChange={(e) => set("concurrent_channels", Number(e.target.value))} />
          </Field>
          <Field label="発信方式">
            <Select value={t.call_mode} onChange={(e) => set("call_mode", e.target.value as CallTask["call_mode"])}>
              <option value="individual">1人用</option>
              <option value="group">複数人用（グループ）</option>
            </Select>
          </Field>
          {t.call_mode === "group" && (
            <Field label="グループ">
              <Select value={t.operator_group_id ?? ""} onChange={(e) => set("operator_group_id", e.target.value || null)}>
                <option value="">選択してください</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="発信者番号">
            <Input value={t.caller_id_number ?? ""} onChange={(e) => set("caller_id_number", e.target.value)} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={t.enable_live_transcription} onChange={(e) => set("enable_live_transcription", e.target.checked)} />
          リアルタイム文字起こし＆終話後AI要約
        </label>
      </div>
    </Dialog>
  );
}
