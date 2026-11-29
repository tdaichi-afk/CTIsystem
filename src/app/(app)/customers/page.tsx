"use client";
import * as React from "react";
import { PhoneForwarded, Search } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button, Card, Field, Input, PageHeader, Select, Table, Tabs } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { CustomerDrawer } from "@/components/customer-drawer";
import { CreateTaskDialog, type TaskSource } from "@/components/create-task-dialog";
import { CUSTOMER_STATUSES, STATUS_LABELS, type CustomerStatus } from "@/lib/constants";
import { formatDateTime } from "@/lib/utils";
import type { CallTask, Customer } from "@/lib/types";
import { useRouter } from "next/navigation";

const PAGE_SIZE = 50;
type TabValue = "all" | CustomerStatus;

const jstStart = (d: string) => new Date(`${d}T00:00:00+09:00`).toISOString();
const jstEnd = (d: string) => new Date(new Date(`${d}T00:00:00+09:00`).getTime() + 86_400_000).toISOString();

export default function CustomersPage() {
  const router = useRouter();
  const [tab, setTab] = React.useState<TabValue>("all");
  const [q, setQ] = React.useState("");
  const [qInput, setQInput] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [taskId, setTaskId] = React.useState("");
  const [tasks, setTasks] = React.useState<Pick<CallTask, "id" | "name">[]>([]);
  const [page, setPage] = React.useState(0);
  const [rows, setRows] = React.useState<Customer[]>([]);
  const [total, setTotal] = React.useState(0);
  const [counts, setCounts] = React.useState<Record<string, number>>({});
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [taskSource, setTaskSource] = React.useState<TaskSource | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    void getBrowserSupabase()
      .from("call_tasks")
      .select("id,name")
      .order("created_at", { ascending: false })
      .then(({ data }) => setTasks(data ?? []));
  }, []);

  const buildQuery = React.useCallback(
    (select: string, opts: { head?: boolean; status?: TabValue } = {}) => {
      const sb = getBrowserSupabase();
      const sel = taskId ? `${select}, task_leads!inner(task_id)` : select;
      let query = sb.from("customers").select(sel, { count: "exact", head: opts.head }).eq("is_blacklisted", false);
      const st = opts.status ?? tab;
      if (st !== "all") query = query.eq("latest_status", st);
      if (taskId) query = query.eq("task_leads.task_id", taskId);
      if (from) query = query.gte("last_called_at", jstStart(from));
      if (to) query = query.lt("last_called_at", jstEnd(to));
      if (q) {
        const s = q.replace(/[%,()*]/g, " ").trim();
        if (s) query = query.or(`company_name.ilike.%${s}%,phone_number.ilike.%${s}%,contact_name.ilike.%${s}%`);
      }
      return query;
    },
    [tab, taskId, from, to, q],
  );

  const load = React.useCallback(async () => {
    setLoading(true);
    const { data, count } = await buildQuery("*")
      .order("last_called_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    setRows((data ?? []) as unknown as Customer[]);
    setTotal(count ?? 0);
    setLoading(false);
    const entries = await Promise.all(
      (["all", ...CUSTOMER_STATUSES] as TabValue[]).map(async (s) => {
        const { count } = await buildQuery("id", { head: true, status: s });
        return [s, count ?? 0] as const;
      }),
    );
    setCounts(Object.fromEntries(entries));
  }, [buildQuery, page]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    setPage(0);
    setSelected(new Set());
  }, [tab, taskId, from, to, q]);

  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () =>
    setSelected((s) => {
      const n = new Set(s);
      if (allOnPage) rows.forEach((r) => n.delete(r.id));
      else rows.forEach((r) => n.add(r.id));
      return n;
    });

  const currentFilters = {
    statuses: tab === "all" ? undefined : [tab],
    q: q || undefined,
    lastCalledFrom: from || undefined,
    lastCalledTo: to || undefined,
    taskId: taskId || undefined,
  };

  return (
    <div>
      <PageHeader
        title="顧客管理・再架電センター"
        description="電話番号単位で名寄せした全顧客と、最新ステータス・通話履歴を一元管理します。"
        actions={
          <>
            <Button
              variant="outline"
              disabled={total === 0}
              onClick={() => setTaskSource({ kind: "customers", customerFilters: currentFilters, count: total })}
            >
              <PhoneForwarded className="h-4 w-4" />
              この絞り込み条件で再架電（{total.toLocaleString()}件）
            </Button>
            <Button
              disabled={selected.size === 0}
              onClick={() => setTaskSource({ kind: "customers", customerIds: [...selected], count: selected.size })}
            >
              <PhoneForwarded className="h-4 w-4" />
              選択した顧客で再架電タスクを作成（{selected.size}件）
            </Button>
          </>
        }
      />

      <Card className="mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <Field label="キーワード（会社名・電話番号・担当者）">
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                setQ(qInput);
              }}
            >
              <Input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="例: 株式会社" />
              <Button variant="outline" size="icon" aria-label="検索">
                <Search className="h-4 w-4" />
              </Button>
            </form>
          </Field>
          <Field label="最終架電日（から）">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="最終架電日（まで）">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="タスク名">
            <Select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              <option value="">すべてのタスク</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>

      <Tabs<TabValue>
        value={tab}
        onChange={setTab}
        items={[
          { value: "all", label: "すべて", count: counts.all },
          ...CUSTOMER_STATUSES.map((s) => ({ value: s as TabValue, label: STATUS_LABELS[s], count: counts[s] })),
        ]}
      />

      <Card className="mt-3">
        <Table>
          <thead>
            <tr>
              <th className="w-8">
                <input type="checkbox" checked={allOnPage} onChange={toggleAll} aria-label="ページ内を全選択" />
              </th>
              <th>会社名</th>
              <th>電話番号</th>
              <th>担当者</th>
              <th>最新ステータス</th>
              <th className="text-right">架電回数</th>
              <th>最終架電日時</th>
              <th>メモ</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpenId(c.id)}>
                <td onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (n.has(c.id)) n.delete(c.id);
                        else n.add(c.id);
                        return n;
                      })
                    }
                  />
                </td>
                <td className="font-medium">{c.company_name || "—"}</td>
                <td className="font-mono text-xs">{c.phone_number}</td>
                <td>{c.contact_name || "—"}</td>
                <td>
                  <StatusBadge status={c.latest_status} />
                </td>
                <td className="text-right">{c.call_count}</td>
                <td className="text-xs">{formatDateTime(c.last_called_at)}</td>
                <td className="max-w-xs truncate text-xs text-slate-500">{c.memo?.split("\n")[0]}</td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="py-10 text-center text-slate-400">
                  該当する顧客はいません
                </td>
              </tr>
            )}
          </tbody>
        </Table>
        <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-slate-500">
          <span>
            {total.toLocaleString()} 件中 {total ? page * PAGE_SIZE + 1 : 0}–{Math.min(total, (page + 1) * PAGE_SIZE)} 件
          </span>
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

      <CustomerDrawer customerId={openId} onClose={() => setOpenId(null)} onChanged={load} />
      {taskSource && (
        <CreateTaskDialog
          open
          source={taskSource}
          onClose={() => setTaskSource(null)}
          onCreated={() => {
            setSelected(new Set());
            router.push("/tasks");
          }}
        />
      )}
    </div>
  );
}
