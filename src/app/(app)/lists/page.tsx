"use client";
import * as React from "react";
import { ArrowRightLeft, DownloadCloud, Pencil, RefreshCw, Shuffle, Trash2, Upload, Users } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Dialog, Field, Input, PageHeader, Select, Switch, Table, useToast } from "@/components/ui";
import { cn, formatDateTime } from "@/lib/utils";
import type { AppUser, CallList, Script } from "@/lib/types";

/** リスト × 担当者の件数（userId が "" = 未割り振り） */
type Stat = { total: number; pending: number };
type Stats = Record<string, Record<string, Stat>>;
type Metrics = {
  total: number;
  called: number;
  call_count: number;
  connected: number;
  appointments: number;
  unused: number;
  within_15d: number;
  d15_30: number;
  over_30d: number;
};
type SyncRun = {
  id: string;
  trigger: "cron" | "manual";
  started_at: string;
  finished_at: string | null;
  sent: number;
  skipped: number;
  detail: { list: string; skipped_reason?: string; error?: string; rows: number }[];
  error: string | null;
};
type ListWithService = CallList & { callnexus_service?: string | null; callnexus_export_id?: string | null; category?: string | null };
const NO_CATEGORY = "未分類";
/** 「CallNexus反映」の結果（src/lib/callnexus-pull.ts の PullResult と同じ形） */
type PullResult = {
  members: {
    renamed: { from: string; to: string }[];
    linked: number;
    created: { name: string; email: string; password: string }[];
    skipped: { name: string; reason: string }[];
  };
};
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");

export default function ListsPage() {
  const toast = useToast();
  const [lists, setLists] = React.useState<ListWithService[]>([]);
  const [lastRun, setLastRun] = React.useState<SyncRun | null>(null);
  const [pendingSync, setPendingSync] = React.useState(0);
  const [syncing, setSyncing] = React.useState(false);
  const [pulling, setPulling] = React.useState(false);
  const [pullResult, setPullResult] = React.useState<PullResult | null>(null);
  const [serviceList, setServiceList] = React.useState<ListWithService | null>(null);
  const [stats, setStats] = React.useState<Stats>({});
  const [metrics, setMetrics] = React.useState<Record<string, Metrics>>({});
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [allocList, setAllocList] = React.useState<CallList | null>(null);

  const load = React.useCallback(async () => {
    const sb = getBrowserSupabase();
    const [{ data: l }, { data: s }, { data: u }, { data: m }, { data: run }, { count: pend }] = await Promise.all([
      sb.from("call_lists").select("*").order("created_at", { ascending: false }),
      sb.rpc("call_list_stats"),
      sb.from("users").select("*").order("created_at"),
      sb.rpc("call_list_metrics"),
      sb.from("callnexus_sync_runs").select("*").order("started_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("call_records").select("id", { count: "exact", head: true }).is("callnexus_synced_at", null).not("ended_at", "is", null),
    ]);
    setLastRun((run as SyncRun | null) ?? null);
    setPendingSync(pend ?? 0);
    setMetrics(
      Object.fromEntries(
        ((m ?? []) as (Metrics & { list_id: string })[]).map((r) => [
          r.list_id,
          Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "list_id" ? v : Number(v)])) as unknown as Metrics,
        ]),
      ),
    );
    setLists((l ?? []) as ListWithService[]);
    const st: Stats = {};
    for (const r of (s ?? []) as { list_id: string; assigned_user_id: string | null; total: number; pending: number }[]) {
      st[r.list_id] ??= {};
      st[r.list_id][r.assigned_user_id ?? ""] = { total: Number(r.total), pending: Number(r.pending) };
    }
    setStats(st);
    setUsers((u ?? []) as AppUser[]);
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function remove(l: CallList) {
    if (!window.confirm(`リスト「${l.name}」を削除します。作成済みの発信タスクと通話履歴は残ります。よろしいですか？`)) return;
    const res = await fetch(`/api/lists/${l.id}`, { method: "DELETE" });
    if (!res.ok) return toast((await res.json()).error ?? "削除に失敗しました", "error");
    void load();
  }

  async function syncNow() {
    setSyncing(true);
    const res = await fetch("/api/callnexus/sync", { method: "POST" });
    const j = await res.json();
    setSyncing(false);
    if (!res.ok) toast(j.error ?? "送信に失敗しました", "error");
    else toast(`CallNexus へ ${j.sent.toLocaleString()} 件送信しました${j.skipped ? `（サービス名未設定で ${j.skipped} 件保留）` : ""}`, j.skipped ? "info" : "success");
    void load();
  }

  async function pullNow() {
    setPulling(true);
    try {
      const res = await fetch("/api/callnexus/pull", { method: "POST" });
      const j = await res.json().catch(() => ({ error: "反映に失敗しました" }));
      if (!res.ok) toast(j.error ?? "反映に失敗しました", "error");
      else setPullResult(j as PullResult);
    } finally {
      setPulling(false);
      void load();
    }
  }

  const userName = (id: string) => users.find((u) => u.id === id)?.name ?? "（削除済み）";
  // カテゴリー（クライアントなど）→ リスト名の順に並べる。未分類は最後
  const groups = React.useMemo(() => {
    const g = new Map<string, ListWithService[]>();
    for (const l of lists) {
      const k = l.category?.trim() || NO_CATEGORY;
      g.set(k, [...(g.get(k) ?? []), l]);
    }
    return [...g.entries()]
      .map(([k, ls]) => [k, ls.sort((a, b) => a.name.localeCompare(b.name, "ja"))] as const)
      .sort(([a], [b]) => (a === NO_CATEGORY ? 1 : b === NO_CATEGORY ? -1 : a.localeCompare(b, "ja")));
  }, [lists]);

  return (
    <div>
      <PageHeader
        title="リスト管理・割り振り"
        description="リスト名をつけて CSV を一括アップロードし、メンバーに件数を割り振ります。割り振った分は各メンバーの「発信タスク」に表示されます。"
        actions={
          <Button onClick={() => setUploading(true)}>
            <Upload className="h-4 w-4" />
            リストをアップロード
          </Button>
        }
      />

      <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="text-sm">
          <div className="font-medium">
            CallNexus 連携 <span className="ml-1 text-xs font-normal text-slate-500">毎日21時に、その日までの未送信の架電結果を自動で送信します</span>
          </div>
          <div className="mt-1 text-xs text-slate-600">
            未送信 <span className="font-semibold">{pendingSync.toLocaleString()}</span> 件
            {lastRun ? (
              <>
                {" ・ "}最終送信 {formatDateTime(lastRun.started_at)}（{lastRun.trigger === "cron" ? "自動" : "手動"}）{" "}
                {lastRun.error ? (
                  <span className="text-rose-600">失敗: {lastRun.error}</span>
                ) : (
                  <>
                    送信 {lastRun.sent.toLocaleString()} 件
                    {lastRun.skipped > 0 && <span className="text-amber-700">・保留 {lastRun.skipped.toLocaleString()} 件（サービス名未設定）</span>}
                  </>
                )}
              </>
            ) : (
              " ・ まだ送信していません"
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={pullNow} disabled={pulling || syncing} title="CallNexus のメンバー名を CTIsystem にそろえます（リストは CallNexus の「CTIへ連携」で送られてきます）">
            <DownloadCloud className={cn("h-3.5 w-3.5", pulling && "animate-pulse")} />
            {pulling ? "反映中…" : "CallNexus反映"}
          </Button>
          <Button size="sm" variant="outline" onClick={syncNow} disabled={syncing || pulling}>
            <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
            {syncing ? "送信中…" : "今すぐ送信"}
          </Button>
        </div>
      </Card>
      <PullResultDialog result={pullResult} onClose={() => setPullResult(null)} />

      <Card>
        <Table>
          <thead>
            <tr>
              <th rowSpan={2}>リスト名・担当別（未発信 / 割り振り）</th>
              <th rowSpan={2} className="text-right">件数</th>
              <th rowSpan={2} className="text-right">架電済み</th>
              <th rowSpan={2} className="text-right">架電回数</th>
              <th colSpan={4} className="border-b border-slate-200 text-center">クーリング（最終架電日）</th>
              <th rowSpan={2} className="text-right">アポ</th>
              <th rowSpan={2} className="text-right">獲得率</th>
              <th rowSpan={2} className="text-right">未割り振り</th>
              <th rowSpan={2} className="text-right">操作</th>
            </tr>
            <tr>
              <th className="text-right">未使用</th>
              <th className="text-right">15日以内</th>
              <th className="text-right">15〜30日前</th>
              <th className="text-right">30日以上前</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(([cat, ls]) => (
              <React.Fragment key={cat}>
                <tr className="bg-slate-50">
                  <td colSpan={12} className="py-2 text-xs font-semibold text-slate-700">
                    {cat}
                    <span className="ml-2 font-normal text-slate-500">
                      {ls.length} リスト ・ {ls.reduce((a, l) => a + (metrics[l.id]?.total ?? 0), 0).toLocaleString()} 件
                    </span>
                  </td>
                </tr>
            {ls.map((l) => {
              const s = stats[l.id] ?? {};
              const m = metrics[l.id];
              const total = m?.total ?? Object.values(s).reduce((a, b) => a + b.total, 0);
              const unassigned = s[""]?.total ?? 0;
              const members = Object.entries(s).filter(([k]) => k);
              const n = (v: number | undefined) => (v ?? 0).toLocaleString();
              return (
                <tr key={l.id}>
                  <td>
                    <div className="font-medium">
                      {l.name}
                      {l.callnexus_export_id && <Badge className="ml-2 bg-sky-50 text-sky-700">CallNexus から連携</Badge>}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {members.map(([uid, v]) => (
                        <Badge key={uid} className="bg-slate-100 text-slate-700">
                          {userName(uid)} {v.pending.toLocaleString()} / {v.total.toLocaleString()}
                        </Badge>
                      ))}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      {formatDateTime(l.created_at)} 取込 ・ カテゴリー・CallNexus サービス:{" "}
                      <button className="inline-flex items-center gap-0.5 text-slate-600 hover:underline" onClick={() => setServiceList(l)}>
                        {l.callnexus_service || <span className="text-amber-700">未設定</span>}
                        <Pencil className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                  <td className="text-right font-medium">{total.toLocaleString()}</td>
                  <td className="text-right">
                    {n(m?.called)}
                    <div className="text-[11px] text-slate-400">{pct(m?.called ?? 0, total)}</div>
                  </td>
                  <td className="text-right">{n(m?.call_count)}</td>
                  <td className="text-right">{n(m?.unused)}</td>
                  <td className="text-right text-sky-700" title="クーリング中">{n(m?.within_15d)}</td>
                  <td className="text-right">{n(m?.d15_30)}</td>
                  <td className="text-right">{n(m?.over_30d)}</td>
                  <td className="text-right">{n(m?.appointments)}</td>
                  <td className="text-right font-semibold text-emerald-700" title="アポ ÷ リスト件数">
                    {pct(m?.appointments ?? 0, total)}
                    <div className="text-[11px] font-normal text-slate-400">対架電 {pct(m?.appointments ?? 0, m?.called ?? 0)}</div>
                  </td>
                  <td className="text-right">
                    <span className={cn(unassigned > 0 && "font-semibold text-amber-700")}>{unassigned.toLocaleString()}</span>
                  </td>
                  <td>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" onClick={() => setAllocList(l)}>
                        <Users className="h-3.5 w-3.5" />
                        割り振り
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => remove(l)} title="削除">
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
              </React.Fragment>
            ))}
            {lists.length === 0 && (
              <tr>
                <td colSpan={12} className="py-10 text-center text-slate-400">
                  リストはまだありません。「リストをアップロード」から始めましょう。
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </Card>
      <p className="mt-2 text-xs text-slate-500">
        架電済み・架電回数・アポはこのリストから作った発信タスクでの実績です。クーリングは顧客の最終架電日（他のタスクでの架電も含む）で区分します。獲得率 = アポ ÷ リスト件数。
      </p>

      <UploadListDialog
        open={uploading}
        onClose={() => setUploading(false)}
        onDone={(l) => {
          void load();
          setUploading(false);
          setAllocList(l);
        }}
      />
      <ServiceDialog list={serviceList} onClose={() => setServiceList(null)} onSaved={load} />
      <AllocateDialog list={allocList} stats={allocList ? stats[allocList.id] ?? {} : {}} users={users} onClose={() => setAllocList(null)} onChanged={load} />
    </div>
  );
}

function UploadListDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (l: CallList) => void }) {
  const toast = useToast();
  const [name, setName] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [drag, setDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (open) {
      setName("");
      setCategory("");
      setFile(null);
    }
  }, [open]);

  async function submit() {
    if (!name.trim()) return toast("リスト名を入力してください", "error");
    if (!file) return toast("CSVファイルを選択してください", "error");
    setBusy(true);
    const fd = new FormData();
    fd.append("name", name.trim());
    fd.append("category", category.trim());
    fd.append("file", file);
    const res = await fetch("/api/lists", { method: "POST", body: fd });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) return toast(j.error ?? "アップロードに失敗しました", "error");
    const skipped = [j.invalid && `番号不正 ${j.invalid}`, j.duplicatesInFile && `重複 ${j.duplicatesInFile}`, j.blacklisted && `ブラックリスト ${j.blacklisted}`]
      .filter(Boolean)
      .join("・");
    toast(`「${j.list.name}」に ${j.inserted.toLocaleString()} 件登録しました${skipped ? `（除外: ${skipped}）` : ""}。続けて割り振りできます。`, "success");
    onDone(j.list as CallList);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="リストをアップロード"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? "アップロード中…" : "アップロード"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="カテゴリー（任意）" hint="クライアント名など。リスト管理でこの見出しの下に並びます">
          <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="例: 株式会社〇〇" />
        </Field>
        <Field label="リスト名">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 12月 東京 IT企業リスト" />
        </Field>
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
            if (f) setFile(f);
          }}
          onClick={() => inputRef.current?.click()}
          className={cn(
            "flex h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed text-sm",
            drag ? "border-emerald-500 bg-emerald-50" : "border-slate-300 bg-slate-50",
          )}
        >
          <Upload className="mb-2 h-6 w-6 text-slate-400" />
          {file ? file.name : "ここに CSV をドラッグ＆ドロップ、またはクリックして選択"}
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setFile(f);
              e.target.value = "";
            }}
          />
        </div>
        <p className="text-xs text-slate-500">
          必須列: 「電話番号」。任意: 「会社名」「担当者」。その他の列は顧客のカスタム項目として保存されます。UTF-8 / Shift_JIS 対応。ブラックリストの番号は自動で除外されます。
        </p>
      </div>
    </Dialog>
  );
}

function AllocateDialog({
  list,
  stats,
  users,
  onClose,
  onChanged,
}: {
  list: CallList | null;
  stats: Record<string, Stat>;
  users: AppUser[];
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [checked, setChecked] = React.useState<Set<string>>(new Set());
  const [counts, setCounts] = React.useState<Record<string, number>>({});
  const [scripts, setScripts] = React.useState<Script[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [reassignFrom, setReassignFrom] = React.useState<AppUser | null>(null);
  const [settings, setSettings] = React.useState({
    aiMode: "human_direct" as "ai_hybrid" | "human_direct",
    scriptId: "",
    enableLiveTranscription: true,
    carrierMode: "twilio_pstn" as "byoc_sip" | "twilio_pstn",
    ringTimeoutSec: 14,
    concurrentChannels: 1,
  });

  React.useEffect(() => {
    if (!list) return;
    setChecked(new Set());
    setCounts({});
    void getBrowserSupabase()
      .from("scripts")
      .select("*")
      .eq("status", "published")
      .order("created_at", { ascending: false })
      .then(({ data }) => setScripts((data ?? []) as Script[]));
  }, [list]);

  if (!list) return null;
  const unassigned = stats[""]?.total ?? 0;
  const requested = Object.entries(counts).reduce((a, [uid, n]) => a + (checked.has(uid) ? n || 0 : 0), 0);
  const set = <K extends keyof typeof settings>(k: K, v: (typeof settings)[K]) => setSettings((s) => ({ ...s, [k]: v }));

  function splitEvenly() {
    const ids = users.filter((u) => checked.has(u.id)).map((u) => u.id);
    if (!ids.length) return toast("割り振るメンバーにチェックを入れてください", "error");
    const base = Math.floor(unassigned / ids.length);
    let rest = unassigned % ids.length;
    const next: Record<string, number> = {};
    for (const id of ids) {
      next[id] = base + (rest > 0 ? 1 : 0);
      rest--;
    }
    setCounts(next);
  }

  async function allocate() {
    if (!list) return;
    const allocations = users.filter((u) => checked.has(u.id) && (counts[u.id] ?? 0) > 0).map((u) => ({ userId: u.id, count: counts[u.id] }));
    if (!allocations.length) return toast("メンバーにチェックを入れて件数を入力してください", "error");
    if (requested > unassigned) return toast(`未割り振りは ${unassigned} 件です。件数を減らしてください`, "error");
    if (settings.aiMode === "ai_hybrid" && !settings.scriptId) return toast("AIハイブリッド架電ではスクリプトを選択してください", "error");
    setBusy(true);
    const res = await fetch(`/api/lists/${list.id}/allocate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allocations, settings }),
    });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) return toast(j.error ?? "割り振りに失敗しました", "error");
    toast(`${j.assigned.toLocaleString()} 件を割り振りました${j.shortage > 0 ? `（${j.shortage} 件は他の操作で先に割り振られたため不足）` : ""}`, "success");
    setChecked(new Set());
    setCounts({});
    await onChanged();
  }

  return (
    <Dialog
      open={!!list}
      onClose={onClose}
      wide
      title={`割り振り — ${list.name}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            閉じる
          </Button>
          <Button onClick={allocate} disabled={busy || requested === 0}>
            {busy ? "割り振り中…" : `${requested.toLocaleString()} 件を割り振る`}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex items-center justify-between rounded-md bg-slate-50 px-4 py-3">
          <div className="text-sm">
            未割り振り <span className="text-lg font-bold">{unassigned.toLocaleString()}</span> 件
            <span className="ml-2 text-xs text-slate-500">割り振り済みの分は自動割り振りの対象になりません。変更は各メンバーの「変更」から。</span>
          </div>
          <Button size="sm" variant="outline" onClick={splitEvenly} disabled={unassigned === 0}>
            <Shuffle className="h-3.5 w-3.5" />
            チェックした人に均等割り
          </Button>
        </div>

        <Table>
          <thead>
            <tr>
              <th className="w-8" />
              <th>メンバー</th>
              <th className="text-right">割り振り済み</th>
              <th className="text-right">うち未発信</th>
              <th className="w-32">今回追加</th>
              <th className="text-right">割り振り変更</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const s = stats[u.id];
              return (
                <tr key={u.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={checked.has(u.id)}
                      onChange={(e) =>
                        setChecked((c) => {
                          const n = new Set(c);
                          if (e.target.checked) n.add(u.id);
                          else n.delete(u.id);
                          return n;
                        })
                      }
                    />
                  </td>
                  <td>
                    {u.name}
                    <span className="ml-1 text-xs text-slate-400">{u.role === "admin" ? "管理者" : "オペレーター"}</span>
                  </td>
                  <td className="text-right">{(s?.total ?? 0).toLocaleString()}</td>
                  <td className="text-right">{(s?.pending ?? 0).toLocaleString()}</td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      value={checked.has(u.id) ? counts[u.id] ?? "" : ""}
                      disabled={!checked.has(u.id)}
                      onChange={(e) => setCounts((c) => ({ ...c, [u.id]: Math.max(0, Number(e.target.value)) }))}
                    />
                  </td>
                  <td className="text-right">
                    <Button size="sm" variant="ghost" disabled={!s?.pending} onClick={() => setReassignFrom(u)}>
                      <ArrowRightLeft className="h-3.5 w-3.5" />
                      変更
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>

        <div className="rounded-md border p-4">
          <div className="mb-3 text-sm font-medium">
            発信タスクの設定 <span className="text-xs font-normal text-slate-500">（メンバーごとに「{list.name}（名前）」のタスクを作成。既にある人はそのタスクに追加）</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="架電モード">
              <Select value={settings.aiMode} onChange={(e) => set("aiMode", e.target.value as typeof settings.aiMode)}>
                <option value="human_direct">🎧 人間のみ直接</option>
                <option value="ai_hybrid">🤖 AIハイブリッド</option>
              </Select>
            </Field>
            {settings.aiMode === "ai_hybrid" ? (
              <Field label="トークスクリプト">
                <Select value={settings.scriptId} onChange={(e) => set("scriptId", e.target.value)}>
                  <option value="">選択してください</option>
                  {scripts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <div className="flex items-end pb-2">
                <Switch checked={settings.enableLiveTranscription} onChange={(v) => set("enableLiveTranscription", v)} label="文字起こし＆AI要約" />
              </div>
            )}
            <Field label="回線モード">
              <Select value={settings.carrierMode} onChange={(e) => set("carrierMode", e.target.value as typeof settings.carrierMode)}>
                <option value="twilio_pstn">通常 Twilio 回線</option>
                <option value="byoc_sip">BYOC 国内IP回線</option>
              </Select>
            </Field>
            <Field label="発信タイムアウト（秒）">
              <Input type="number" min={5} max={60} value={settings.ringTimeoutSec} onChange={(e) => set("ringTimeoutSec", Number(e.target.value))} />
            </Field>
            <Field label="同時発信チャンネル数">
              <Input type="number" min={1} max={50} value={settings.concurrentChannels} onChange={(e) => set("concurrentChannels", Number(e.target.value))} />
            </Field>
          </div>
        </div>
      </div>

      <ReassignDialog
        listId={list.id}
        from={reassignFrom}
        pending={reassignFrom ? stats[reassignFrom.id]?.pending ?? 0 : 0}
        users={users}
        onClose={() => setReassignFrom(null)}
        onDone={onChanged}
      />
    </Dialog>
  );
}

function ReassignDialog({
  listId,
  from,
  pending,
  users,
  onClose,
  onDone,
}: {
  listId: string;
  from: AppUser | null;
  pending: number;
  users: AppUser[];
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [to, setTo] = React.useState("");
  const [count, setCount] = React.useState(0);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    setTo("");
    setCount(pending);
  }, [from, pending]);

  if (!from) return null;

  async function submit() {
    if (!from) return;
    if (!to) return toast("移動先を選んでください", "error");
    if (count <= 0 || count > pending) return toast(`1〜${pending} 件で指定してください`, "error");
    setBusy(true);
    const res = await fetch(`/api/lists/${listId}/reassign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fromUserId: from.id, toUserId: to === "__unassign" ? null : to, count }),
    });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) return toast(j.error ?? "変更に失敗しました", "error");
    toast(`${j.moved.toLocaleString()} 件の割り振りを変更しました`, "success");
    await onDone();
    onClose();
  }

  return (
    <Dialog
      open={!!from}
      onClose={onClose}
      title={`割り振り変更 — ${from.name}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? "変更中…" : "変更する"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {from.name} さんの<strong>未発信 {pending.toLocaleString()} 件</strong>から移動できます。発信済みの分は通話履歴を残すため移動しません。
        </p>
        <Field label="移動先">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">選択してください</option>
            {users
              .filter((u) => u.id !== from.id)
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            <option value="__unassign">未割り振りに戻す</option>
          </Select>
        </Field>
        <Field label="件数">
          <Input type="number" min={1} max={pending} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        </Field>
      </div>
    </Dialog>
  );
}

function ServiceDialog({ list, onClose, onSaved }: { list: ListWithService | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = React.useState("");
  const [category, setCategory] = React.useState("");
  React.useEffect(() => {
    setValue(list?.callnexus_service ?? "");
    setCategory(list?.category ?? "");
  }, [list]);
  if (!list) return null;

  async function save() {
    if (!list) return;
    const { error } = await getBrowserSupabase()
      .from("call_lists")
      .update({ callnexus_service: value.trim() || null, category: category.trim() || null })
      .eq("id", list.id);
    if (error) return toast(error.message, "error");
    toast("保存しました", "success");
    onSaved();
    onClose();
  }

  return (
    <Dialog
      open={!!list}
      onClose={onClose}
      title={`リストの設定 — ${list.name}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button onClick={save}>保存</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="カテゴリー" hint="リスト管理の見出し（クライアント名など）。空欄なら「未分類」">
          <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="例: 株式会社〇〇" />
        </Field>
        <Field label="CallNexus のサービス名" hint="CallNexus の「サービス管理」に登録した名前と同じにしてください。未設定のリストの架電結果は送信を保留します">
          <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="例: 業務効率化SaaS" />
        </Field>
      </div>
    </Dialog>
  );
}

function PullResultDialog({ result, onClose }: { result: PullResult | null; onClose: () => void }) {
  if (!result) return null;
  const { members } = result;
  return (
    <Dialog open={!!result} onClose={onClose} title="CallNexus反映の結果" wide footer={<Button onClick={onClose}>閉じる</Button>}>
      <div className="space-y-4 text-sm">
        <section>
          <h3 className="mb-1 font-medium">メンバー</h3>
          <p className="text-slate-600">
            名前をそろえた {members.renamed.length} 人 ・ 新しく紐付けた {members.linked} 人 ・ 新規作成 {members.created.length} 人
            {members.skipped.length > 0 && <> ・ 取り込めなかった {members.skipped.length} 人</>}
          </p>
          {members.renamed.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-slate-600">
              {members.renamed.map((r) => (
                <li key={r.from + r.to}>
                  {r.from} → <span className="font-medium text-slate-900">{r.to}</span>
                </li>
              ))}
            </ul>
          )}
          {members.created.length > 0 && (
            <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3">
              <p className="mb-2 text-xs text-amber-800">
                新しく作成したオペレーターの仮パスワードです。この画面を閉じると二度と表示されません。本人に伝え、ログイン後に変更してもらってください。
              </p>
              <Table>
                <thead>
                  <tr>
                    <th>名前</th>
                    <th>メールアドレス</th>
                    <th>仮パスワード</th>
                  </tr>
                </thead>
                <tbody>
                  {members.created.map((c) => (
                    <tr key={c.email}>
                      <td>{c.name}</td>
                      <td>{c.email}</td>
                      <td className="font-mono">{c.password}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
          {members.skipped.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs text-slate-500">
              {members.skipped.map((m) => (
                <li key={m.name}>
                  {m.name}: {m.reason}
                </li>
              ))}
            </ul>
          )}
        </section>
        <p className="text-xs text-slate-500">リストは CallNexus のアプローチリストで絞り込んでから「CTIへ連携」で送ると、ここにカテゴリー別に追加されます。</p>
      </div>
    </Dialog>
  );
}
