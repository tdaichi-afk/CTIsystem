"use client";
import * as React from "react";
import { BellRing, Bot, PhoneCall, Wifi } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Field, Input, Switch, Textarea, useToast } from "@/components/ui";
import { useTwilio } from "@/components/twilio-provider";
import { TranscriptView } from "@/components/transcript-view";
import { StatusBadge } from "@/components/status-badge";
import { RESULT_STATUSES, STATUS_LABELS, type ResultStatus } from "@/lib/constants";
import { cn, formatDateTime, formatDuration } from "@/lib/utils";
import type { AppUser, CallRecord, CallTask, Customer } from "@/lib/types";

/* ------------------------------------------------------------------ */
/* ライブ通話の購読（DB 変更 + interim ブロードキャスト）                  */
/* ------------------------------------------------------------------ */
function useLiveRecord(recordId: string | null) {
  const [record, setRecord] = React.useState<CallRecord | null>(null);
  const [interim, setInterim] = React.useState<{ role: string; text: string } | null>(null);
  React.useEffect(() => {
    setRecord(null);
    setInterim(null);
    if (!recordId) return;
    const sb = getBrowserSupabase();
    void sb.from("call_records").select("*").eq("id", recordId).single().then(({ data }) => setRecord(data as CallRecord));
    const ch = sb
      .channel(`call:${recordId}`)
      .on("broadcast", { event: "interim" }, ({ payload }) => {
        const p = payload as { role: string; text: string; final: boolean };
        setInterim({ role: p.role, text: p.text });
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "call_records", filter: `id=eq.${recordId}` }, (msg) => {
        setRecord(msg.new as CallRecord);
        setInterim(null);
      })
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [recordId]);
  return { record, interim };
}

export default function OperatorPage() {
  const toast = useToast();
  const twilio = useTwilio();
  const { user } = twilio;
  const [me, setMe] = React.useState<AppUser>(user);
  const [ping, setPing] = React.useState<number | null>(null);
  const [liveCalls, setLiveCalls] = React.useState<CallRecord[]>([]);
  const [myTaskIds, setMyTaskIds] = React.useState<Set<string> | null>(null);
  const [watchId, setWatchId] = React.useState<string | null>(null);
  const [takingOver, setTakingOver] = React.useState<string | null>(null);

  // 自分のユーザー状態を購読
  React.useEffect(() => {
    const sb = getBrowserSupabase();
    void sb.from("users").select("*").eq("id", user.id).single().then(({ data }) => data && setMe(data as AppUser));
    const ch = sb
      .channel(`me:${user.id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "users", filter: `id=eq.${user.id}` }, (m) => setMe(m.new as AppUser))
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [user.id]);

  // 通信 Ping
  React.useEffect(() => {
    const run = async () => {
      const t0 = performance.now();
      try {
        await fetch("/api/ping", { cache: "no-store" });
        setPing(Math.round(performance.now() - t0));
      } catch {
        setPing(null);
      }
    };
    void run();
    const t = setInterval(run, 5000);
    return () => clearInterval(t);
  }, []);

  // ページ離脱時に自動チェックアウト
  React.useEffect(() => {
    const onUnload = () => {
      if (me.is_checked_in) navigator.sendBeacon("/api/operator/presence", JSON.stringify({ checkedIn: false }));
    };
    window.addEventListener("pagehide", onUnload);
    return () => window.removeEventListener("pagehide", onUnload);
  }, [me.is_checked_in]);

  // 自分が担当するタスク（所有 or 所属グループ）
  React.useEffect(() => {
    const sb = getBrowserSupabase();
    void (async () => {
      const [{ data: tasks }, { data: groups }] = await Promise.all([
        sb.from("call_tasks").select("id,owner_user_id,operator_group_id,call_mode").neq("status", "archived"),
        sb.from("operator_group_members").select("group_id").eq("user_id", user.id),
      ]);
      const myGroups = new Set((groups ?? []).map((g) => g.group_id));
      setMyTaskIds(
        new Set(
          ((tasks ?? []) as CallTask[])
            .filter((t) => (t.call_mode === "group" ? t.operator_group_id && myGroups.has(t.operator_group_id) : t.owner_user_id === user.id))
            .map((t) => t.id),
        ),
      );
    })();
  }, [user.id]);

  // 進行中の AI 通話一覧
  const loadLive = React.useCallback(async () => {
    const since = new Date(Date.now() - 30 * 60_000).toISOString();
    const { data } = await getBrowserSupabase()
      .from("call_records")
      .select("*")
      .is("ended_at", null)
      .eq("ai_mode", "ai_hybrid")
      .eq("connection_status", "connected")
      .gte("started_at", since)
      .order("started_at", { ascending: false });
    setLiveCalls((data ?? []) as CallRecord[]);
  }, []);
  React.useEffect(() => {
    void loadLive();
    const sb = getBrowserSupabase();
    const ch = sb
      .channel("operator-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "call_records" }, () => void loadLive())
      .subscribe();
    const t = setInterval(loadLive, 10_000);
    return () => {
      clearInterval(t);
      void sb.removeChannel(ch);
    };
  }, [loadLive]);

  const relevant = liveCalls.filter(
    (r) => user.role === "admin" || r.assigned_operator_id === user.id || (r.task_id && myTaskIds?.has(r.task_id)),
  );
  const handoffs = relevant.filter((r) => r.handoff_status === "triggered_unanswered");
  const aiCalls = relevant.filter((r) => r.handoff_status === "not_triggered");

  // 引き継ぎ要求が来たら通知音
  const prevHandoffs = React.useRef(0);
  React.useEffect(() => {
    if (handoffs.length > prevHandoffs.current && me.is_checked_in) beep();
    prevHandoffs.current = handoffs.length;
  }, [handoffs.length, me.is_checked_in]);

  async function setCheckin(v: boolean) {
    if (!v && twilio.callStatus !== "none" && !window.confirm("通話中です。チェックアウトしますか？")) return;
    const res = await fetch("/api/operator/presence", { method: "POST", body: JSON.stringify({ checkedIn: v }) });
    if (!res.ok) return toast("切替に失敗しました", "error");
    setMe((m) => ({ ...m, is_checked_in: v, status: v ? "idle" : "offline" }));
    toast(v ? "チェックインしました。着信を待ち受けます。" : "チェックアウトしました", "success");
  }

  async function takeover(recordId: string) {
    if (twilio.callStatus !== "none") return toast("通話中は電話を代われません", "error");
    if (twilio.deviceState !== "registered") return toast("ブラウザ通話の準備ができていません（マイクを許可してください）", "error");
    setTakingOver(recordId);
    const res = await fetch("/api/twilio/takeover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recordId }),
    });
    const j = await res.json();
    setTakingOver(null);
    if (!res.ok) return toast(j.error ?? "切替に失敗しました", "error");
    toast(`電話を代わりました（切替 ${j.switchMs}ms）`, "success");
  }

  const focusId = twilio.activeRecordId ?? twilio.wrapUpRecordId ?? watchId;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-3 shadow-sm">
        <div className="flex items-center gap-4">
          <h1 className="text-lg font-bold">オペレーター通話モニター</h1>
          <Badge
            className={cn(
              me.status === "talking" ? "bg-rose-100 text-rose-800" : me.status === "ringing" ? "bg-amber-100 text-amber-800" : me.status === "idle" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600",
            )}
          >
            {{ idle: "待機中", ringing: "呼出中", talking: "通話中・後処理中", offline: "オフライン" }[me.status]}
          </Badge>
        </div>
        <div className="flex items-center gap-5 text-sm">
          <span className={cn("flex items-center gap-1", ping === null ? "text-rose-600" : ping > 300 ? "text-amber-600" : "text-emerald-700")}>
            <Wifi className="h-4 w-4" />
            {ping === null ? "通信エラー" : `${ping} ms`}
          </span>
          <span className="text-slate-500">
            ブラウザ通話: {twilio.deviceState === "registered" ? "待受OK" : twilio.deviceState === "error" ? `エラー ${twilio.deviceError ?? ""}` : "準備中"}
          </span>
          <Switch checked={me.is_checked_in} onChange={setCheckin} label={me.is_checked_in ? "チェックイン中" : "チェックアウト中"} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <div className="space-y-5 xl:col-span-3">
          {focusId ? (
            <CallPanel
              recordId={focusId}
              mode={twilio.activeRecordId === focusId ? "active" : twilio.wrapUpRecordId === focusId ? "wrapup" : "watch"}
              onTakeover={() => takeover(focusId)}
              takingOver={takingOver === focusId}
              onWrapped={() => twilio.setWrapUpRecordId(null)}
              onCloseWatch={() => setWatchId(null)}
            />
          ) : (
            <Card className="flex h-64 flex-col items-center justify-center text-slate-400">
              <PhoneCall className="mb-2 h-8 w-8" />
              {me.is_checked_in ? "着信待ちです。人間直接モードの通話はつながった瞬間に自動で接続されます。" : "チェックインすると着信を受けられます"}
            </Card>
          )}
        </div>

        <div className="space-y-5 xl:col-span-2">
          <Card>
            <div className="flex items-center gap-2 border-b px-4 py-3 font-semibold">
              <BellRing className="h-4 w-4 text-amber-500" />
              引き継ぎ要求 <span className="text-sm font-normal text-slate-500">{handoffs.length}件</span>
            </div>
            <div className="divide-y">
              {handoffs.length === 0 && <div className="px-4 py-6 text-center text-sm text-slate-400">引き継ぎ要求はありません</div>}
              {handoffs.map((r) => (
                <LiveCallRow key={r.id} record={r} highlight onWatch={() => setWatchId(r.id)} onTakeover={() => takeover(r.id)} busy={takingOver === r.id} />
              ))}
            </div>
          </Card>
          <Card>
            <div className="flex items-center gap-2 border-b px-4 py-3 font-semibold">
              <Bot className="h-4 w-4 text-indigo-500" />
              AI 通話中 <span className="text-sm font-normal text-slate-500">{aiCalls.length}件</span>
            </div>
            <div className="divide-y">
              {aiCalls.length === 0 && <div className="px-4 py-6 text-center text-sm text-slate-400">AI 通話はありません</div>}
              {aiCalls.map((r) => (
                <LiveCallRow key={r.id} record={r} onWatch={() => setWatchId(r.id)} onTakeover={() => takeover(r.id)} busy={takingOver === r.id} />
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function LiveCallRow({
  record,
  highlight,
  onWatch,
  onTakeover,
  busy,
}: {
  record: CallRecord;
  highlight?: boolean;
  onWatch: () => void;
  onTakeover: () => void;
  busy: boolean;
}) {
  const last = (record.transcript_full ?? []).filter((t) => t.role !== "system").slice(-2);
  return (
    <div className={cn("px-4 py-3", highlight && "bg-amber-50")}>
      <div className="flex items-center justify-between gap-2">
        <button onClick={onWatch} className="text-left">
          <div className="font-medium">{record.company_name || record.phone_number}</div>
          <div className="text-xs text-slate-500">{formatDateTime(record.started_at)} から通話中</div>
        </button>
        <Button variant={highlight ? "success" : "outline"} size={highlight ? "md" : "sm"} disabled={busy} onClick={onTakeover}>
          📞 {busy ? "切替中…" : "電話を代わる"}
        </Button>
      </div>
      {last.length > 0 && (
        <div className="mt-2 space-y-0.5 text-xs text-slate-600">
          {last.map((t, i) => (
            <div key={i} className="truncate">
              <span className="font-semibold">{t.role === "ai" ? "AI" : t.role === "customer" ? "顧客" : "オペ"}:</span> {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CallPanel({
  recordId,
  mode,
  onTakeover,
  takingOver,
  onWrapped,
  onCloseWatch,
}: {
  recordId: string;
  mode: "active" | "wrapup" | "watch";
  onTakeover: () => void;
  takingOver: boolean;
  onWrapped: () => void;
  onCloseWatch: () => void;
}) {
  const toast = useToast();
  const twilio = useTwilio();
  const { record, interim } = useLiveRecord(recordId);
  const [customer, setCustomer] = React.useState<Customer | null>(null);
  const [history, setHistory] = React.useState<CallRecord[]>([]);
  const [result, setResult] = React.useState<ResultStatus | null>(null);
  const [memo, setMemo] = React.useState("");
  const [nextAt, setNextAt] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setResult(null);
    setMemo("");
    setNextAt("");
  }, [recordId]);

  React.useEffect(() => {
    if (!record?.customer_id) return;
    const sb = getBrowserSupabase();
    void sb.from("customers").select("*").eq("id", record.customer_id).single().then(({ data }) => setCustomer(data as Customer));
    void sb
      .from("call_records")
      .select("*")
      .eq("customer_id", record.customer_id)
      .neq("id", record.id)
      .order("started_at", { ascending: false })
      .limit(5)
      .then(({ data }) => setHistory((data ?? []) as CallRecord[]));
  }, [record?.customer_id, record?.id]);

  React.useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [record?.transcript_full?.length, interim?.text]);

  async function saveWrapUp() {
    if (!result) return toast("ステータスを選択してください", "error");
    setSaving(true);
    const res = await fetch(`/api/records/${recordId}/wrapup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resultStatus: result,
        memo,
        nextCallAt: nextAt ? new Date(nextAt).toISOString() : null,
        callActive: mode === "active",
      }),
    });
    setSaving(false);
    const j = await res.json();
    if (!res.ok) return toast(j.error ?? "保存に失敗しました", "error");
    if (mode === "active") {
      twilio.markWrapped(recordId);
      toast("保存しました。切断後は自動で待機に戻ります。", "success");
    } else {
      toast("保存しました。次の着信を待ち受けます。", "success");
      onWrapped();
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <div className="text-xs text-slate-500">
            {mode === "active" ? "🟢 通話中" : mode === "wrapup" ? "📝 終話後の登録" : "👀 モニタリング中"}
            {twilio.callStatus === "open" && mode === "active" && ` ${formatDuration(twilio.talkSec)}`}
          </div>
          <div className="text-lg font-bold">{customer?.company_name || record?.company_name || "—"}</div>
          <div className="text-sm text-slate-500">
            {customer?.contact_name && `${customer.contact_name} 様 ・ `}
            <span className="font-mono">{record?.phone_number}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {customer && <StatusBadge status={customer.latest_status} />}
          {mode === "watch" && record && !record.ended_at && (
            <Button variant="success" disabled={takingOver} onClick={onTakeover}>
              📞 {takingOver ? "切替中…" : "電話を代わる"}
            </Button>
          )}
          {mode === "watch" && (
            <Button variant="ghost" size="sm" onClick={onCloseWatch}>
              閉じる
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-0 md:grid-cols-2">
        <div className="border-b p-4 md:border-r md:border-b-0">
          <div className="mb-2 text-xs font-semibold text-slate-500">ライブ文字起こし</div>
          <div ref={scrollRef} className="h-80 overflow-y-auto pr-1">
            <TranscriptView entries={record?.transcript_full ?? []} interim={interim} />
          </div>
        </div>
        <div className="space-y-3 p-4 text-sm">
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-500">過去メモ</div>
            <div className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-md bg-slate-50 p-2 text-xs">{customer?.memo || "（なし）"}</div>
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-500">前回までの通話（{customer?.call_count ?? 0}回）</div>
            <div className="space-y-1">
              {history.length === 0 && <div className="text-xs text-slate-400">初回の通話です</div>}
              {history.map((h) => (
                <div key={h.id} className="rounded-md border border-slate-100 p-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span>{formatDateTime(h.started_at)}</span>
                    <StatusBadge status={h.result_status} />
                  </div>
                  {(h.ai_summary || h.operator_memo) && <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-slate-600">{h.operator_memo || h.ai_summary}</div>}
                </div>
              ))}
            </div>
          </div>
          {Object.keys(customer?.custom_fields ?? {}).length > 0 && (
            <div className="rounded-md bg-slate-50 p-2 text-xs">
              {Object.entries(customer!.custom_fields).map(([k, v]) => (
                <div key={k}>
                  <span className="text-slate-500">{k}:</span> {String(v)}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {mode !== "watch" && (
        <div className="border-t bg-slate-50 p-4">
          <div className="mb-2 text-xs font-semibold text-slate-500">通話結果{mode === "active" ? "（通話中でも入力できます）" : ""}</div>
          <div className="mb-3 flex flex-wrap gap-2">
            {RESULT_STATUSES.map((s) => (
              <button
                key={s}
                onClick={() => setResult(s)}
                className={cn(
                  "rounded-md border px-3 py-1.5 text-sm",
                  result === s ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white hover:bg-slate-100",
                )}
              >
                {STATUS_LABELS[s]}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="md:col-span-2">
              <Field label="メモ">
                <Textarea rows={3} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="担当者名・資料送付先・次回の話題など" />
              </Field>
            </div>
            <div className="space-y-3">
              {result === "callback" && (
                <Field label="再架電予定日時">
                  <Input type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)} />
                </Field>
              )}
              <Button className="w-full" onClick={saveWrapUp} disabled={saving || !result}>
                {saving ? "保存中…" : "保存して次へ"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    o.connect(g);
    g.connect(ctx.destination);
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    o.start();
    o.stop(ctx.currentTime + 0.25);
  } catch {}
}
