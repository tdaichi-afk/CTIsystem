"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Download, PhoneForwarded } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Field, Input, PageHeader, Select, Sheet, Table } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { AudioPlayer } from "@/components/audio-player";
import { TranscriptView } from "@/components/transcript-view";
import { CreateTaskDialog } from "@/components/create-task-dialog";
import { AI_MODE_LABELS, CONNECTION_LABELS, END_REASON_LABELS, HANDOFF_LABELS, RESULT_STATUSES, STATUS_LABELS } from "@/lib/constants";
import { formatAppointment, formatDateTime, formatDuration, formatYen } from "@/lib/utils";
import type { AppUser, CallRecord, CallTask } from "@/lib/types";

const PAGE_SIZE = 50;
const jstStart = (d: string) => new Date(`${d}T00:00:00+09:00`).toISOString();
const jstEnd = (d: string) => new Date(new Date(`${d}T00:00:00+09:00`).getTime() + 86_400_000).toISOString();

interface Filters {
  from: string;
  to: string;
  aiMode: string;
  resultStatus: string;
  endReason: string;
  operatorId: string;
  taskId: string;
  connection: string;
  q: string;
}
const EMPTY: Filters = { from: "", to: "", aiMode: "", resultStatus: "", endReason: "", operatorId: "", taskId: "", connection: "", q: "" };

export default function RecordsPage() {
  const router = useRouter();
  const [f, setF] = React.useState<Filters>(() => {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
    const weekAgo = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date(Date.now() - 6 * 86_400_000));
    return { ...EMPTY, from: weekAgo, to: today };
  });
  const [rows, setRows] = React.useState<CallRecord[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(0);
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [tasks, setTasks] = React.useState<Pick<CallTask, "id" | "name">[]>([]);
  const [detail, setDetail] = React.useState<CallRecord | null>(null);
  const [recall, setRecall] = React.useState(false);

  React.useEffect(() => {
    const sb = getBrowserSupabase();
    void sb.from("users").select("*").order("name").then(({ data }) => setUsers((data ?? []) as AppUser[]));
    void sb.from("call_tasks").select("id,name").order("created_at", { ascending: false }).then(({ data }) => setTasks(data ?? []));
  }, []);

  const load = React.useCallback(async () => {
    let q = getBrowserSupabase().from("call_records").select("*", { count: "exact" });
    if (f.from) q = q.gte("started_at", jstStart(f.from));
    if (f.to) q = q.lt("started_at", jstEnd(f.to));
    if (f.aiMode) q = q.eq("ai_mode", f.aiMode);
    if (f.resultStatus) q = f.resultStatus === "none" ? q.is("result_status", null) : q.eq("result_status", f.resultStatus);
    if (f.endReason) q = q.eq("end_reason", f.endReason);
    if (f.operatorId) q = q.eq("assigned_operator_id", f.operatorId);
    if (f.taskId) q = q.eq("task_id", f.taskId);
    if (f.connection) q = q.eq("connection_status", f.connection);
    if (f.q) {
      const s = f.q.replace(/[%,()*]/g, " ").trim();
      if (s) q = q.or(`company_name.ilike.%${s}%,phone_number.ilike.%${s}%`);
    }
    const { data, count } = await q.order("started_at", { ascending: false }).range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    setRows((data ?? []) as CallRecord[]);
    setTotal(count ?? 0);
  }, [f, page]);

  React.useEffect(() => {
    void load();
  }, [load]);
  React.useEffect(() => setPage(0), [f]);

  const set = (k: keyof Filters, v: string) => setF((x) => ({ ...x, [k]: v }));
  const userName = (id: string | null) => users.find((u) => u.id === id)?.name ?? "—";
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]);
  const recordFilters = Object.fromEntries(Object.entries(f).filter(([, v]) => v));

  return (
    <div>
      <PageHeader
        title="通話履歴＆CSV一括ダウンロード"
        description="録音・文字起こし・AI要約を確認し、絞り込み結果からそのまま再架電できます。"
        actions={
          <>
            <Button variant="outline" disabled={total === 0} onClick={() => setRecall(true)}>
              <PhoneForwarded className="h-4 w-4" />
              この条件で再架電タスクを作成
            </Button>
            <a href={`/api/records/export?${params}`}>
              <Button>
                <Download className="h-4 w-4" />
                CSV一括ダウンロード（{total.toLocaleString()}件）
              </Button>
            </a>
          </>
        }
      />

      <Card className="mb-4 p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Field label="開始日">
            <Input type="date" value={f.from} onChange={(e) => set("from", e.target.value)} />
          </Field>
          <Field label="終了日">
            <Input type="date" value={f.to} onChange={(e) => set("to", e.target.value)} />
          </Field>
          <Field label="架電モード">
            <Select value={f.aiMode} onChange={(e) => set("aiMode", e.target.value)}>
              <option value="">すべて</option>
              <option value="ai_hybrid">🤖 AIハイブリッド</option>
              <option value="human_direct">🎧 人間直接</option>
            </Select>
          </Field>
          <Field label="ステータス">
            <Select value={f.resultStatus} onChange={(e) => set("resultStatus", e.target.value)}>
              <option value="">すべて</option>
              {RESULT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
              <option value="none">未登録</option>
            </Select>
          </Field>
          <Field label="終了理由">
            <Select value={f.endReason} onChange={(e) => set("endReason", e.target.value)}>
              <option value="">すべて</option>
              {Object.entries(END_REASON_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {k === "no_answer_timeout" ? "未応答タイムアウト（14秒）" : v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="担当オペレーター">
            <Select value={f.operatorId} onChange={(e) => set("operatorId", e.target.value)}>
              <option value="">すべて</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="タスク">
            <Select value={f.taskId} onChange={(e) => set("taskId", e.target.value)}>
              <option value="">すべて</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="接続状況">
            <Select value={f.connection} onChange={(e) => set("connection", e.target.value)}>
              <option value="">すべて</option>
              <option value="connected">接続</option>
              <option value="unconnected">未接続</option>
            </Select>
          </Field>
          <Field label="会社名・電話番号">
            <Input value={f.q} onChange={(e) => set("q", e.target.value)} />
          </Field>
          <div className="flex items-end">
            <Button variant="ghost" onClick={() => setF(EMPTY)}>
              条件をクリア
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <Table>
          <thead>
            <tr>
              <th>発信日時</th>
              <th>会社名 / 電話番号</th>
              <th>モード</th>
              <th>担当</th>
              <th>接続</th>
              <th>終了理由</th>
              <th>引き継ぎ</th>
              <th>結果</th>
              <th className="text-right">通話</th>
              <th className="text-right">利用料金</th>
              <th>録音</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setDetail(r)}>
                <td className="text-xs">{formatDateTime(r.started_at)}</td>
                <td>
                  <div className="font-medium">{r.company_name || "—"}</div>
                  <div className="font-mono text-xs text-slate-500">{r.phone_number}</div>
                </td>
                <td className="text-xs">{AI_MODE_LABELS[r.ai_mode]}</td>
                <td className="text-xs">{userName(r.assigned_operator_id)}</td>
                <td className="text-xs">{r.ended_at ? CONNECTION_LABELS[r.connection_status] : <Badge className="bg-emerald-100 text-emerald-800">通話中</Badge>}</td>
                <td className="text-xs">{r.end_reason ? END_REASON_LABELS[r.end_reason] : "—"}</td>
                <td className="text-xs">{HANDOFF_LABELS[r.handoff_status]}</td>
                <td>
                  <StatusBadge status={r.result_status} />
                </td>
                <td className="text-right text-xs">{formatDuration(r.duration_sec)}</td>
                <td className="text-right text-xs">{formatYen(r.estimated_cost_jpy)}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <AudioPlayer storageRef={r.recording_url} compact />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={11} className="py-10 text-center text-slate-400">
                  該当する通話はありません
                </td>
              </tr>
            )}
          </tbody>
        </Table>
        <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-slate-500">
          <span>{total.toLocaleString()} 件</span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              前へ
            </Button>
            <Button size="sm" variant="outline" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}>
              次へ
            </Button>
          </div>
        </div>
      </Card>

      <Sheet
        open={!!detail}
        onClose={() => setDetail(null)}
        title={detail ? `${detail.company_name || detail.phone_number} — ${formatDateTime(detail.started_at)}` : ""}
      >
        {detail && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div>モード: {AI_MODE_LABELS[detail.ai_mode]}</div>
              <div>担当: {userName(detail.assigned_operator_id)}</div>
              <div>終了理由: {detail.end_reason ? END_REASON_LABELS[detail.end_reason] : "—"}</div>
              <div>引き継ぎ: {HANDOFF_LABELS[detail.handoff_status]}</div>
              <div>通話時間: {formatDuration(detail.duration_sec)}（うちオペレーター {formatDuration(detail.operator_talk_sec)}）</div>
              <div>
                利用料金: {formatYen(detail.estimated_cost_jpy)}
              </div>
              <div className="col-span-2 flex items-center gap-2">
                結果: <StatusBadge status={detail.result_status} />
              </div>
            </div>
            <AudioPlayer storageRef={detail.recording_url} />
            {(detail.appointment_at || detail.appointment_note) && (
              <div className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
                <div className="mb-1 text-xs font-semibold text-emerald-700">商談日時（通話から自動で読み取り）</div>
                {formatAppointment(detail.appointment_at, detail.appointment_note)}
              </div>
            )}
            {detail.ai_summary && (
              <div className="whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-sm">
                <div className="mb-1 text-xs font-semibold text-slate-500">AI要約</div>
                {detail.ai_summary}
              </div>
            )}
            {detail.operator_memo && (
              <div className="rounded-md bg-slate-50 p-3 text-sm">
                <div className="mb-1 text-xs font-semibold text-slate-500">オペレーターメモ</div>
                {detail.operator_memo}
              </div>
            )}
            <div>
              <div className="mb-2 text-xs font-semibold text-slate-500">文字起こし</div>
              <TranscriptView entries={detail.transcript_full ?? []} />
            </div>
          </div>
        )}
      </Sheet>

      {recall && (
        <CreateTaskDialog
          open
          source={{ kind: "records", recordFilters, count: total }}
          onClose={() => setRecall(false)}
          onCreated={() => router.push("/tasks")}
        />
      )}
    </div>
  );
}
