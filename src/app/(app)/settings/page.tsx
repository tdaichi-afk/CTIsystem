"use client";
import * as React from "react";
import { CalendarPlus, Plus, Trash2, Upload } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Dialog, Field, Input, PageHeader, Select, Table, Tabs, useToast } from "@/components/ui";
import { useTwilio } from "@/components/twilio-provider";
import { formatDateTime } from "@/lib/utils";
import type { AppUser, Customer, OperatorGroup } from "@/lib/types";

type Tab = "users" | "groups" | "blacklist" | "billing";

export default function SettingsPage() {
  const [tab, setTab] = React.useState<Tab>("users");
  return (
    <div>
      <PageHeader title="ユーザー・グループ・ブラックリスト・料金の設定" />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        items={[
          { value: "users", label: "オペレーター" },
          { value: "groups", label: "グループ編成" },
          { value: "blacklist", label: "ブラックリスト" },
          { value: "billing", label: "利用料金" },
        ]}
      />
      <div className="mt-4">
        {tab === "users" && <UsersTab />}
        {tab === "groups" && <GroupsTab />}
        {tab === "blacklist" && <BlacklistTab />}
        {tab === "billing" && <BillingTab />}
      </div>
    </div>
  );
}

/* ---------------- オペレーター ---------------- */
function UsersTab() {
  const toast = useToast();
  const { user: me } = useTwilio();
  const isAdmin = me.role === "admin";
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [adding, setAdding] = React.useState(false);
  const [form, setForm] = React.useState({ email: "", password: "", name: "", role: "operator" as AppUser["role"], maxChannels: 3, expiresAt: "" });

  const load = React.useCallback(async () => {
    const { data } = await getBrowserSupabase().from("users").select("*").order("created_at");
    setUsers((data ?? []) as AppUser[]);
  }, []);
  React.useEffect(() => {
    void load();
    const sb = getBrowserSupabase();
    const ch = sb
      .channel("settings-users")
      .on("postgres_changes", { event: "*", schema: "public", table: "users" }, () => void load())
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [load]);

  async function update(id: string, patch: Partial<AppUser>) {
    const { error } = await getBrowserSupabase().from("users").update(patch).eq("id", id);
    if (error) return toast(error.message, "error");
    void load();
  }

  async function extend(u: AppUser, days: number) {
    const base = u.expires_at && new Date(u.expires_at).getTime() > Date.now() ? new Date(u.expires_at) : new Date();
    base.setDate(base.getDate() + days);
    await update(u.id, { expires_at: base.toISOString() });
    toast(`${u.name} の有効期限を ${formatDateTime(base.toISOString())} まで延長しました`, "success");
  }

  async function add() {
    const res = await fetch("/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null }),
    });
    const j = await res.json();
    if (!res.ok) return toast(j.error ?? "追加に失敗しました", "error");
    toast("アカウントを追加しました", "success");
    setAdding(false);
    setForm({ email: "", password: "", name: "", role: "operator", maxChannels: 3, expiresAt: "" });
    void load();
  }

  async function remove(u: AppUser) {
    if (!window.confirm(`${u.name}（${u.email}）を削除しますか？`)) return;
    const res = await fetch(`/api/users?id=${u.id}`, { method: "DELETE" });
    const j = await res.json();
    if (!res.ok) return toast(j.error ?? "削除に失敗しました", "error");
    void load();
  }

  return (
    <Card>
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="text-sm text-slate-500">{isAdmin ? "管理者はアカウントの追加・権限・同時発信数・有効期限を変更できます" : "閲覧のみ（変更は管理者が行います）"}</div>
        {isAdmin && (
          <Button onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" />
            オペレーターを追加
          </Button>
        )}
      </div>
      <Table>
        <thead>
          <tr>
            <th>名前</th>
            <th>メール</th>
            <th>権限</th>
            <th>同時発信ch</th>
            <th>状態</th>
            <th>有効期限</th>
            <th className="text-right">操作</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const expired = u.expires_at && new Date(u.expires_at).getTime() < Date.now();
            return (
              <tr key={u.id}>
                <td>
                  {isAdmin ? <Input className="h-8" defaultValue={u.name} onBlur={(e) => e.target.value !== u.name && update(u.id, { name: e.target.value })} /> : u.name}
                </td>
                <td className="text-xs">{u.email}</td>
                <td>
                  {isAdmin && u.id !== me.id ? (
                    <Select className="h-8" value={u.role} onChange={(e) => update(u.id, { role: e.target.value as AppUser["role"] })}>
                      <option value="operator">オペレーター</option>
                      <option value="admin">管理者</option>
                    </Select>
                  ) : u.role === "admin" ? (
                    "管理者"
                  ) : (
                    "オペレーター"
                  )}
                </td>
                <td>
                  {isAdmin ? (
                    <Input
                      className="h-8 w-20"
                      type="number"
                      min={1}
                      defaultValue={u.max_channels}
                      onBlur={(e) => Number(e.target.value) !== u.max_channels && update(u.id, { max_channels: Number(e.target.value) })}
                    />
                  ) : (
                    u.max_channels
                  )}
                </td>
                <td>
                  <Badge className={u.is_checked_in ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}>
                    {u.is_checked_in ? { idle: "待機中", ringing: "呼出中", talking: "通話中", offline: "オフライン" }[u.status] : "チェックアウト"}
                  </Badge>
                </td>
                <td className={expired ? "text-xs text-rose-600" : "text-xs"}>{u.expires_at ? formatDateTime(u.expires_at) : "無期限"}</td>
                <td>
                  {isAdmin && (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => extend(u, 30)}>
                        <CalendarPlus className="h-3.5 w-3.5" />
                        30日延長
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => update(u.id, { expires_at: null })}>
                        無期限
                      </Button>
                      {u.id !== me.id && (
                        <Button size="sm" variant="ghost" onClick={() => remove(u)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="オペレーターを追加"
        footer={
          <>
            <Button variant="outline" onClick={() => setAdding(false)}>
              キャンセル
            </Button>
            <Button onClick={add}>追加</Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="名前">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="メールアドレス（ログインID）">
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="初期パスワード（8文字以上）">
            <Input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          <Field label="権限">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as AppUser["role"] })}>
              <option value="operator">オペレーター</option>
              <option value="admin">管理者</option>
            </Select>
          </Field>
          <Field label="同時発信チャンネル数">
            <Input type="number" min={1} value={form.maxChannels} onChange={(e) => setForm({ ...form, maxChannels: Number(e.target.value) })} />
          </Field>
          <Field label="有効期限（任意）">
            <Input type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}

/* ---------------- グループ ---------------- */
function GroupsTab() {
  const toast = useToast();
  const [groups, setGroups] = React.useState<OperatorGroup[]>([]);
  const [members, setMembers] = React.useState<{ group_id: string; user_id: string }[]>([]);
  const [users, setUsers] = React.useState<AppUser[]>([]);
  const [newName, setNewName] = React.useState("");

  const load = React.useCallback(async () => {
    const sb = getBrowserSupabase();
    const [{ data: g }, { data: m }, { data: u }] = await Promise.all([
      sb.from("operator_groups").select("*").order("created_at"),
      sb.from("operator_group_members").select("*"),
      sb.from("users").select("*").order("name"),
    ]);
    setGroups((g ?? []) as OperatorGroup[]);
    setMembers(m ?? []);
    setUsers((u ?? []) as AppUser[]);
  }, []);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    if (!newName.trim()) return;
    const { error } = await getBrowserSupabase().from("operator_groups").insert({ name: newName.trim() });
    if (error) return toast(error.message, "error");
    setNewName("");
    void load();
  }

  async function toggleMember(groupId: string, userId: string, on: boolean) {
    const sb = getBrowserSupabase();
    const { error } = on
      ? await sb.from("operator_group_members").insert({ group_id: groupId, user_id: userId })
      : await sb.from("operator_group_members").delete().eq("group_id", groupId).eq("user_id", userId);
    if (error) return toast(error.message, "error");
    void load();
  }

  return (
    <div className="space-y-4">
      <Card className="flex items-end gap-2 p-4">
        <Field label="新しいグループ名">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例: 東京チーム" />
        </Field>
        <Button onClick={create}>
          <Plus className="h-4 w-4" />
          作成
        </Button>
      </Card>
      {groups.map((g) => (
        <Card key={g.id} className="p-4">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Input
              className="w-56 font-semibold"
              defaultValue={g.name}
              onBlur={(e) => e.target.value !== g.name && getBrowserSupabase().from("operator_groups").update({ name: e.target.value }).eq("id", g.id).then(load)}
            />
            <Select
              className="w-64"
              value={g.ring_mode}
              onChange={(e) => getBrowserSupabase().from("operator_groups").update({ ring_mode: e.target.value }).eq("id", g.id).then(load)}
            >
              <option value="round_robin">順番着信（空いている人に1人ずつ）</option>
              <option value="ring_all">一斉着信（空いている全員を鳴らす）</option>
            </Select>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={async () => {
                if (!window.confirm(`グループ「${g.name}」を削除しますか？`)) return;
                await getBrowserSupabase().from("operator_groups").delete().eq("id", g.id);
                void load();
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              削除
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {users.map((u) => {
              const on = members.some((m) => m.group_id === g.id && m.user_id === u.id);
              return (
                <label
                  key={u.id}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300"}`}
                >
                  <input type="checkbox" className="hidden" checked={on} onChange={(e) => toggleMember(g.id, u.id, e.target.checked)} />
                  {u.name}
                </label>
              );
            })}
          </div>
        </Card>
      ))}
      {groups.length === 0 && <p className="text-sm text-slate-400">グループはまだありません</p>}
    </div>
  );
}

/* ---------------- ブラックリスト ---------------- */
function BlacklistTab() {
  const toast = useToast();
  const [rows, setRows] = React.useState<Customer[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [single, setSingle] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback(async () => {
    const { data } = await getBrowserSupabase().from("customers").select("*").eq("is_blacklisted", true).order("updated_at", { ascending: false }).limit(500);
    setRows((data ?? []) as Customer[]);
  }, []);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function upload(file: File) {
    setBusy(true);
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/blacklist", { method: "POST", body: fd });
    const j = await res.json();
    setBusy(false);
    if (!res.ok) return toast(j.error ?? "登録に失敗しました", "error");
    toast(`${j.registered}件を登録しました${j.invalid ? `（番号不正 ${j.invalid}件）` : ""}`, "success");
    void load();
  }

  async function addSingle() {
    if (!single.trim()) return;
    const blob = new Blob([`電話番号\n${single.trim()}\n`], { type: "text/csv" });
    await upload(new File([blob], "single.csv"));
    setSingle("");
  }

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Button variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Upload className="h-4 w-4" />
          {busy ? "登録中…" : "ブラックリストCSVを一括登録"}
        </Button>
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
        <div className="flex items-end gap-2">
          <Field label="電話番号を1件追加">
            <Input value={single} onChange={(e) => setSingle(e.target.value)} placeholder="0312345678" />
          </Field>
          <Button onClick={addSingle} disabled={busy}>
            追加
          </Button>
        </div>
        <p className="w-full text-xs text-slate-500">「電話番号」列を含むCSV、または1列目が電話番号のCSV。登録した番号は今後のタスクから自動で除外され、待機中のリードも除外されます。</p>
      </Card>
      <Card>
        <Table>
          <thead>
            <tr>
              <th>電話番号</th>
              <th>会社名</th>
              <th>登録日時</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td className="font-mono text-xs">{c.phone_number}</td>
                <td>{c.company_name || "—"}</td>
                <td className="text-xs">{formatDateTime(c.updated_at)}</td>
                <td className="text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await getBrowserSupabase().from("customers").update({ is_blacklisted: false }).eq("id", c.id);
                      void load();
                    }}
                  >
                    解除
                  </Button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="py-8 text-center text-slate-400">
                  ブラックリストは空です
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}

/* ---------------- 利用料金 ---------------- */
type Rates = { per_call_jpy: number; per_min_pstn_jpy: number; per_min_byoc_jpy: number; per_min_ai_jpy: number; updated_at?: string };
const RATE_FIELDS: { key: keyof Omit<Rates, "updated_at">; label: string; hint: string }[] = [
  { key: "per_call_jpy", label: "発信1回あたり（円）", hint: "つながらなかった発信にもかかります" },
  { key: "per_min_pstn_jpy", label: "通話1分あたり・Twilio 回線（円）", hint: "通話時間を1分単位で切り上げて計算" },
  { key: "per_min_byoc_jpy", label: "通話1分あたり・BYOC 回線（円）", hint: "BYOC を使う設定のときだけ" },
  { key: "per_min_ai_jpy", label: "AI 通話1分あたりの追加（円）", hint: "AIハイブリッドの AI が話している区間（1分単位で切り上げ）" },
];

function BillingTab() {
  const toast = useToast();
  const [rates, setRates] = React.useState<Rates | null>(null);
  const [missing, setMissing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    getBrowserSupabase()
      .from("billing_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error || !data) setMissing(true);
        else setRates(data as Rates);
      });
  }, []);

  async function save() {
    if (!rates) return;
    setBusy(true);
    const patch = Object.fromEntries(RATE_FIELDS.map((f) => [f.key, Math.max(0, Number(rates[f.key]) || 0)]));
    const { error } = await getBrowserSupabase()
      .from("billing_settings")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", 1);
    setBusy(false);
    if (error) return toast(error.message, "error");
    toast("料金単価を保存しました。これから終わる通話に適用されます", "success");
  }

  if (missing)
    return <Card className="p-4 text-sm text-amber-800">料金単価を使うには、Supabase で supabase/migrations/0004_usage_fee.sql を実行してください。</Card>;
  if (!rates) return <Card className="p-4 text-sm text-slate-500">読み込み中…</Card>;

  return (
    <Card className="max-w-2xl space-y-4 p-4">
      <p className="text-sm text-slate-600">
        通話ごとの利用料金 ＝ 発信1回あたり ＋ 通話分数 × 回線の単価 ＋ AI 区間の分数 × AI の追加単価。料金は通話が終わった時点の単価で確定し、単価を変えても過去の通話の料金は変わりません。CallNexus へ架電結果を送るとき「システム利用料」として一緒に送ります。
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {RATE_FIELDS.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            <Input
              type="number"
              min={0}
              step="0.1"
              value={rates[f.key]}
              onChange={(e) => setRates({ ...rates, [f.key]: e.target.value as unknown as number })}
            />
          </Field>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <span className="text-xs text-slate-400">{rates.updated_at ? `最終更新 ${formatDateTime(rates.updated_at)}` : ""}</span>
        <Button onClick={save} disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </Button>
      </div>
    </Card>
  );
}
