"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, Plus, Trash2 } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Card, Dialog, Field, Input, PageHeader, Switch, Table, useToast } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import { DEFAULT_SCRIPT_SETTINGS, DEFAULT_VOICE_SETTINGS } from "@/lib/constants";
import { makeNode, newId } from "@/lib/script-defaults";
import type { Script, ScriptFaq, ScriptNode } from "@/lib/types";

export default function ScriptsPage() {
  const toast = useToast();
  const router = useRouter();
  const [scripts, setScripts] = React.useState<(Script & { node_count: number })[]>([]);
  const [creating, setCreating] = React.useState(false);
  const [name, setName] = React.useState("");
  const [industry, setIndustry] = React.useState("");

  const load = React.useCallback(async () => {
    const sb = getBrowserSupabase();
    const { data } = await sb.from("scripts").select("*, script_nodes(count)").order("created_at", { ascending: false });
    setScripts(
      ((data ?? []) as (Script & { script_nodes: { count: number }[] })[]).map((s) => ({ ...s, node_count: s.script_nodes?.[0]?.count ?? 0 })),
    );
  }, []);
  React.useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    if (!name.trim()) return toast("スクリプト名を入力してください", "error");
    const sb = getBrowserSupabase();
    const scriptId = newId();
    const first = makeNode(scriptId, "play_audio", 0, 0);
    first.name = "第一声";
    first.transcript_text = "お忙しいところ恐れ入ります。わたくし、〇〇株式会社の〇〇と申します。";
    const { error } = await sb.from("scripts").insert({
      id: scriptId,
      name: name.trim(),
      industry: industry.trim(),
      status: "draft",
      voice_settings: DEFAULT_VOICE_SETTINGS,
      settings: DEFAULT_SCRIPT_SETTINGS,
    });
    if (error) return toast(error.message, "error");
    await sb.from("script_nodes").insert(first);
    await sb.from("scripts").update({ initial_node_id: first.id }).eq("id", scriptId);
    router.push(`/scripts/${scriptId}`);
  }

  async function duplicate(s: Script) {
    const sb = getBrowserSupabase();
    const [{ data: nodes }, { data: faqs }] = await Promise.all([
      sb.from("script_nodes").select("*").eq("script_id", s.id),
      sb.from("script_faqs").select("*").eq("script_id", s.id),
    ]);
    const newScriptId = newId();
    const idMap = new Map<string, string>();
    for (const n of (nodes ?? []) as ScriptNode[]) idMap.set(n.id, newId());
    const remap = (id: string | null) => (id ? idMap.get(id) ?? null : null);
    const { error } = await sb.from("scripts").insert({
      id: newScriptId,
      name: `${s.name}（コピー）`,
      industry: s.industry,
      call_type: s.call_type,
      status: "draft",
      default_voice_id: s.default_voice_id,
      voice_settings: s.voice_settings,
      settings: s.settings,
    });
    if (error) return toast(error.message, "error");
    const newNodes = ((nodes ?? []) as ScriptNode[]).map((n) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { created_at, ...rest } = n;
      return {
        ...rest,
        id: idMap.get(n.id)!,
        script_id: newScriptId,
        fallback_node_id: remap(n.fallback_node_id),
        exits: (n.exits ?? []).map((e) => ({ ...e, id: newId(), target_node_id: remap(e.target_node_id) })),
      };
    });
    if (newNodes.length) await sb.from("script_nodes").insert(newNodes);
    const newFaqs = ((faqs ?? []) as ScriptFaq[]).map((f) => ({ ...f, id: newId(), script_id: newScriptId, target_node_id: remap(f.target_node_id) }));
    if (newFaqs.length) await sb.from("script_faqs").insert(newFaqs);
    await sb.from("scripts").update({ initial_node_id: remap(s.initial_node_id) }).eq("id", newScriptId);
    toast("複製しました", "success");
    void load();
  }

  async function togglePublish(s: Script) {
    const status = s.status === "published" ? "draft" : "published";
    await getBrowserSupabase().from("scripts").update({ status }).eq("id", s.id);
    void load();
  }

  async function remove(s: Script) {
    if (!window.confirm(`スクリプト「${s.name}」を削除しますか？（使用中のタスクからは外れます）`)) return;
    const { error } = await getBrowserSupabase().from("scripts").delete().eq("id", s.id);
    if (error) return toast(error.message, "error");
    void load();
  }

  return (
    <div>
      <PageHeader
        title="スクリプト一覧"
        description="AIハイブリッド架電で使うトークスクリプトを、カードと矢印で作ります。無制限に作成・複製できます。"
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" />
            新規作成
          </Button>
        }
      />
      <Card>
        <Table>
          <thead>
            <tr>
              <th>スクリプト名</th>
              <th>業種</th>
              <th>カード数</th>
              <th>音声</th>
              <th>公開</th>
              <th>作成日時</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {scripts.map((s) => (
              <tr key={s.id}>
                <td>
                  <Link href={`/scripts/${s.id}`} className="font-medium hover:underline">
                    {s.name}
                  </Link>
                </td>
                <td className="text-xs">{s.industry || "—"}</td>
                <td className="text-xs">{s.node_count}</td>
                <td className="text-xs">{s.default_voice_id ? <Badge className="bg-indigo-100 text-indigo-800">生成済み</Badge> : <span className="text-slate-400">未生成</span>}</td>
                <td>
                  <Switch checked={s.status === "published"} onChange={() => togglePublish(s)} label={s.status === "published" ? "公開" : "下書き"} />
                </td>
                <td className="text-xs">{formatDateTime(s.created_at)}</td>
                <td>
                  <div className="flex justify-end gap-1">
                    <Link href={`/scripts/${s.id}`}>
                      <Button size="sm" variant="outline">
                        編集
                      </Button>
                    </Link>
                    <Button size="sm" variant="ghost" onClick={() => duplicate(s)} title="複製">
                      <Copy className="h-3.5 w-3.5" />
                      複製
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(s)} title="削除">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {scripts.length === 0 && (
              <tr>
                <td colSpan={7} className="py-10 text-center text-slate-400">
                  スクリプトはまだありません
                </td>
              </tr>
            )}
          </tbody>
        </Table>
      </Card>
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="スクリプトを作成"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreating(false)}>
              キャンセル
            </Button>
            <Button onClick={create}>作成してエディタを開く</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="スクリプト名">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例: B2B テレアポ基本" />
          </Field>
          <Field label="業種（任意）">
            <Input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="例: 不動産・SaaS" />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
