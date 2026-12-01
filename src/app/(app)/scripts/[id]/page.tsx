"use client";
import * as React from "react";
import { use } from "react";
import Link from "next/link";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import { ArrowLeft, Headphones, MessagesSquare, Mic, Pause, Phone, PhoneOff, Play, Plus, Save, Settings2, Sparkles, Star, Trash2, Volume2 } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Badge, Button, Dialog, Field, Input, Select, Switch, Tabs, Textarea, useToast } from "@/components/ui";
import { AudioPlayer } from "@/components/audio-player";
import { DEFAULT_SCRIPT_SETTINGS, NODE_TYPE_LABELS, RESULT_STATUSES, STATUS_LABELS } from "@/lib/constants";
import { makeNode, newId } from "@/lib/script-defaults";
import { applyProposals } from "@/lib/brushup-apply";
import { BrushupDialog } from "./brushup-dialog";
import { SimulateDialog } from "./simulate-dialog";
import { cn } from "@/lib/utils";
import type { BrushupProposal, Script, ScriptExit, ScriptFaq, ScriptNode } from "@/lib/types";

interface Voice {
  voice_id: string;
  name: string;
  category: string;
  preview_url: string | null;
}

type CardData = { node: ScriptNode; isInitial: boolean; stale: boolean };
type CardNode = Node<CardData, "card">;

const TYPE_STYLE = {
  play_audio: { head: "bg-indigo-600", icon: Volume2 },
  transfer: { head: "bg-emerald-600", icon: Headphones },
  hangup: { head: "bg-rose-600", icon: PhoneOff },
} as const;

/* ------------------------------------------------------------------ */
/* カード（React Flow カスタムノード）                                    */
/* ------------------------------------------------------------------ */
function CardNodeView({ data, selected }: NodeProps<CardNode>) {
  const { node, isInitial, stale } = data;
  const style = TYPE_STYLE[node.node_type];
  const Icon = style.icon;
  const handles = node.node_type === "play_audio" ? [...node.exits.map((e) => ({ id: e.id, label: e.label })), { id: "fallback", label: "その他" }] : [];
  return (
    <div className={cn("w-64 rounded-lg border-2 bg-white shadow-md", selected ? "border-slate-900" : "border-slate-200")}>
      <Handle type="target" position={Position.Top} className="!bg-slate-500" />
      <div className={cn("flex items-center gap-1.5 rounded-t-md px-3 py-1.5 text-xs font-semibold text-white", style.head)}>
        <Icon className="h-3.5 w-3.5" />
        {NODE_TYPE_LABELS[node.node_type]}
        {isInitial && (
          <span className="ml-auto flex items-center gap-0.5 rounded bg-white/20 px-1.5">
            <Star className="h-3 w-3" />
            開始
          </span>
        )}
      </div>
      <div className="px-3 py-2">
        <div className="text-sm font-semibold">{node.name || "（無題）"}</div>
        <div className="mt-1 line-clamp-3 text-xs text-slate-600">{node.transcript_text || "台本が未入力です"}</div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {node.audio_url && !stale ? (
            <Badge className="bg-indigo-50 text-indigo-700">🔊 音声あり</Badge>
          ) : (
            <Badge className="bg-amber-50 text-amber-700">音声未生成</Badge>
          )}
          {node.auto_tag && <Badge className="bg-slate-100 text-slate-700">{STATUS_LABELS[node.auto_tag as keyof typeof STATUS_LABELS] ?? node.auto_tag}</Badge>}
        </div>
      </div>
      {handles.length > 0 && (
        <div className="flex border-t border-slate-100">
          {handles.map((h) => (
            <div key={h.id} className="relative flex-1 px-0.5 pb-3 pt-1 text-center text-[10px] leading-tight text-slate-600">
              {h.label}
              <Handle
                type="source"
                id={h.id}
                position={Position.Bottom}
                className={cn("!left-1/2", h.id === "fallback" ? "!bg-slate-400" : "!bg-indigo-500")}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const nodeTypes = { card: CardNodeView };

/* ------------------------------------------------------------------ */
/* エディタ本体                                                          */
/* ------------------------------------------------------------------ */
export default function ScriptEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const toast = useToast();
  const [script, setScript] = React.useState<Script | null>(null);
  const [nodes, setNodes] = React.useState<ScriptNode[]>([]);
  const [faqs, setFaqs] = React.useState<ScriptFaq[]>([]);
  const [deletedNodes, setDeletedNodes] = React.useState<string[]>([]);
  const [deletedFaqs, setDeletedFaqs] = React.useState<string[]>([]);
  const [stale, setStale] = React.useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [panel, setPanel] = React.useState<"card" | "faq">("card");
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [voices, setVoices] = React.useState<Voice[]>([]);
  const [voiceError, setVoiceError] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [brushupOpen, setBrushupOpen] = React.useState(false);
  const [simulateOpen, setSimulateOpen] = React.useState(false);
  const previewRef = React.useRef<HTMLAudioElement | null>(null);
  const [previewing, setPreviewing] = React.useState(false);

  const load = React.useCallback(async () => {
    const sb = getBrowserSupabase();
    const [{ data: s }, { data: n }, { data: f }] = await Promise.all([
      sb.from("scripts").select("*").eq("id", id).single(),
      sb.from("script_nodes").select("id,script_id,node_type,name,transcript_text,audio_url,allow_barge_in,append_hold_audio,auto_tag,position_x,position_y,exits,fallback_node_id").eq("script_id", id),
      sb.from("script_faqs").select("id,script_id,title,keywords,transcript_text,audio_url,post_action,target_node_id").eq("script_id", id),
    ]);
    setScript(s as Script);
    setNodes((n ?? []) as ScriptNode[]);
    setFaqs((f ?? []) as ScriptFaq[]);
    setDeletedNodes([]);
    setDeletedFaqs([]);
    setStale(new Set());
    setDirty(false);
  }, [id]);

  React.useEffect(() => {
    void load();
    fetch("/api/elevenlabs/voices")
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? "ボイス一覧を取得できません");
        setVoices(j.voices);
      })
      .catch((e) => setVoiceError(e.message));
  }, [load]);

  // 未保存の変更があるときの離脱警告
  React.useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const touch = () => setDirty(true);
  const updateNode = (nodeId: string, patch: Partial<ScriptNode>) => {
    setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)));
    if ("transcript_text" in patch || "append_hold_audio" in patch || "node_type" in patch) setStale((s) => new Set(s).add(nodeId));
    touch();
  };
  const updateScript = (patch: Partial<Script>) => {
    setScript((s) => (s ? { ...s, ...patch } : s));
    touch();
  };

  /* ---------- React Flow ---------- */
  const rfNodes: CardNode[] = React.useMemo(
    () =>
      nodes.map((n) => ({
        id: n.id,
        type: "card",
        position: { x: n.position_x, y: n.position_y },
        data: { node: n, isInitial: script?.initial_node_id === n.id, stale: stale.has(n.id) },
        selected: n.id === selectedId,
      })),
    [nodes, script?.initial_node_id, selectedId, stale],
  );

  const rfEdges: Edge[] = React.useMemo(() => {
    const out: Edge[] = [];
    for (const n of nodes) {
      for (const e of n.exits ?? []) {
        if (e.target_node_id) {
          out.push({
            id: `${n.id}:${e.id}`,
            source: n.id,
            sourceHandle: e.id,
            target: e.target_node_id,
            label: e.label,
            markerEnd: { type: MarkerType.ArrowClosed },
            style: { strokeWidth: 2 },
          });
        }
      }
      if (n.fallback_node_id) {
        out.push({
          id: `${n.id}:fallback`,
          source: n.id,
          sourceHandle: "fallback",
          target: n.fallback_node_id,
          label: "その他",
          markerEnd: { type: MarkerType.ArrowClosed },
          style: { strokeDasharray: "5 4", strokeWidth: 2 },
        });
      }
    }
    return out;
  }, [nodes]);

  const onNodesChange: OnNodesChange<CardNode> = React.useCallback((changes) => {
    for (const c of changes.toArray()) {
      if (c.type === "position" && c.position) {
        const pos = c.position;
        setNodes((ns) => ns.map((n) => (n.id === c.id ? { ...n, position_x: pos.x, position_y: pos.y } : n)));
        setDirty(true);
      } else if (c.type === "select" && c.selected) {
        setSelectedId(c.id);
        setPanel("card");
      }
    }
  }, []);

  const onEdgesChange: OnEdgesChange = React.useCallback((changes) => {
    for (const c of changes.toArray()) {
      if (c.type !== "remove") continue;
      const [src, handle] = c.id.split(":");
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== src) return n;
          if (handle === "fallback") return { ...n, fallback_node_id: null };
          return { ...n, exits: n.exits.map((e) => (e.id === handle ? { ...e, target_node_id: null } : e)) };
        }),
      );
      setDirty(true);
    }
  }, []);

  const onConnect = React.useCallback((c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    setNodes((ns) =>
      ns.map((n) => {
        if (n.id !== c.source) return n;
        if (c.sourceHandle === "fallback") return { ...n, fallback_node_id: c.target };
        return { ...n, exits: n.exits.map((e) => (e.id === c.sourceHandle ? { ...e, target_node_id: c.target } : e)) };
      }),
    );
    setDirty(true);
  }, []);

  function addNode(type: ScriptNode["node_type"]) {
    const maxY = nodes.reduce((m, n) => Math.max(m, n.position_y), -200);
    const n = makeNode(id, type, 80 + (nodes.length % 3) * 300, maxY + 260);
    setNodes((ns) => [...ns, n]);
    setSelectedId(n.id);
    setPanel("card");
    if (!script?.initial_node_id) updateScript({ initial_node_id: n.id });
    touch();
  }

  function duplicateNode(src: ScriptNode) {
    const n: ScriptNode = {
      ...src,
      id: newId(),
      name: `${src.name}（コピー）`,
      position_x: src.position_x + 40,
      position_y: src.position_y + 40,
      exits: src.exits.map((e) => ({ ...e, id: newId() })),
    };
    setNodes((ns) => [...ns, n]);
    setStale((s) => new Set(s).add(n.id));
    setSelectedId(n.id);
    touch();
  }

  function deleteNode(nodeId: string) {
    setNodes((ns) =>
      ns
        .filter((n) => n.id !== nodeId)
        .map((n) => ({
          ...n,
          fallback_node_id: n.fallback_node_id === nodeId ? null : n.fallback_node_id,
          exits: n.exits.map((e) => (e.target_node_id === nodeId ? { ...e, target_node_id: null } : e)),
        })),
    );
    setFaqs((fs) => fs.map((f) => (f.target_node_id === nodeId ? { ...f, target_node_id: null } : f)));
    setDeletedNodes((d) => [...d, nodeId]);
    if (script?.initial_node_id === nodeId) updateScript({ initial_node_id: null });
    setSelectedId(null);
    touch();
  }

  /* ---------- AIスクリプトブラッシュアップの改善案を反映（保存は管理者が確認してから） ---------- */
  function applyBrushup(proposals: BrushupProposal[]) {
    const r = applyProposals({ scriptId: id, nodes, faqs }, proposals);
    setNodes(r.nodes);
    setFaqs(r.faqs);
    if (r.staleIds.length) setStale((s) => new Set([...s, ...r.staleIds]));
    if (r.createdNodeIds.length) {
      setSelectedId(r.createdNodeIds[0]);
      setPanel("card");
    }
    touch();
    const skipped = r.skipped.length ? `（${r.skipped.length} 件は反映できませんでした: ${r.skipped[0].reason}）` : "";
    toast(`${r.applied} 件の改善案を反映しました。内容を確認して保存し、音声を一括作成してください${skipped}`, r.skipped.length ? "error" : "success");
  }

  /* ---------- 保存 ---------- */
  async function save(): Promise<boolean> {
    if (!script) return false;
    setSaving(true);
    const sb = getBrowserSupabase();
    try {
      const { error: se } = await sb
        .from("scripts")
        .update({
          name: script.name,
          industry: script.industry,
          status: script.status,
          initial_node_id: script.initial_node_id,
          default_voice_id: script.default_voice_id,
          voice_settings: script.voice_settings,
          settings: script.settings,
        })
        .eq("id", id);
      if (se) throw new Error(se.message);
      if (deletedNodes.length) {
        const { error } = await sb.from("script_nodes").delete().in("id", deletedNodes);
        if (error) throw new Error(error.message);
      }
      if (deletedFaqs.length) {
        const { error } = await sb.from("script_faqs").delete().in("id", deletedFaqs);
        if (error) throw new Error(error.message);
      }
      if (nodes.length) {
        const rows = nodes.map((n) => ({
          id: n.id,
          script_id: id,
          node_type: n.node_type,
          name: n.name,
          transcript_text: n.transcript_text,
          allow_barge_in: n.allow_barge_in,
          append_hold_audio: n.append_hold_audio,
          auto_tag: n.auto_tag || null,
          position_x: n.position_x,
          position_y: n.position_y,
          exits: n.exits,
          fallback_node_id: n.fallback_node_id,
          ...(stale.has(n.id) ? { audio_url: null, mulaw_base64_cache: null } : {}),
        }));
        const { error } = await sb.from("script_nodes").upsert(rows);
        if (error) throw new Error(error.message);
      }
      if (faqs.length) {
        const rows = faqs.map((f) => ({
          id: f.id,
          script_id: id,
          title: f.title,
          keywords: f.keywords,
          transcript_text: f.transcript_text,
          post_action: f.post_action,
          target_node_id: f.target_node_id,
          ...(stale.has(f.id) ? { audio_url: null, mulaw_base64_cache: null } : {}),
        }));
        const { error } = await sb.from("script_faqs").upsert(rows);
        if (error) throw new Error(error.message);
      }
      setDeletedNodes([]);
      setDeletedFaqs([]);
      setDirty(false);
      if (stale.size) {
        setNodes((ns) => ns.map((n) => (stale.has(n.id) ? { ...n, audio_url: null } : n)));
        setFaqs((fs) => fs.map((f) => (stale.has(f.id) ? { ...f, audio_url: null } : f)));
        setStale(new Set());
      }
      toast("保存しました", "success");
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
      return false;
    } finally {
      setSaving(false);
    }
  }

  /* ---------- 音声一括生成 ---------- */
  async function generateAll(nodeIds?: string[]) {
    if (!script?.default_voice_id) return toast("先に ElevenLabs のボイスを選択してください", "error");
    if (!(await save())) return;
    setGenerating(true);
    try {
      const res = await fetch("/api/elevenlabs/generate-script-audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scriptId: id,
          voiceId: script.default_voice_id,
          speed: script.voice_settings.speed,
          stability: script.voice_settings.stability,
          similarityBoost: script.voice_settings.similarity_boost,
          nodeIds,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? "生成に失敗しました");
      if (j.failed?.length) toast(`${j.succeeded}/${j.total} 件生成。失敗: ${j.failed[0].error}`, "error");
      else toast(`${j.succeeded} 件の音声を生成しました（8kHz μ-law）`, "success");
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setGenerating(false);
    }
  }

  function previewVoice() {
    const v = voices.find((x) => x.voice_id === script?.default_voice_id);
    if (!v?.preview_url) return;
    if (previewing) {
      previewRef.current?.pause();
      setPreviewing(false);
      return;
    }
    const a = new Audio(v.preview_url);
    previewRef.current = a;
    a.onended = () => setPreviewing(false);
    void a.play();
    setPreviewing(true);
  }

  if (!script) return <div className="text-slate-400">読み込み中…</div>;
  const selected = nodes.find((n) => n.id === selectedId) ?? null;

  return (
    <div className="-m-6 flex h-screen flex-col">
      {/* ツールバー */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-white px-4 py-2">
        <Link href="/scripts" className="rounded p-1 hover:bg-slate-100" aria-label="一覧へ戻る">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <Input className="w-56 font-semibold" value={script.name} onChange={(e) => updateScript({ name: e.target.value })} />
        <Switch
          checked={script.status === "published"}
          onChange={(v) => updateScript({ status: v ? "published" : "draft" })}
          label={script.status === "published" ? "公開" : "下書き"}
        />
        <div className="mx-2 h-6 w-px bg-slate-200" />
        <div className="flex items-center gap-1">
          <Mic className="h-4 w-4 text-slate-500" />
          <Select
            className="w-56"
            value={script.default_voice_id ?? ""}
            onChange={(e) => updateScript({ default_voice_id: e.target.value || null })}
            title={voiceError ?? undefined}
          >
            <option value="">{voiceError ? "ボイス取得エラー" : "ElevenLabs ボイスを選択"}</option>
            {voices.map((v) => (
              <option key={v.voice_id} value={v.voice_id}>
                {v.category === "cloned" ? "🧬 " : ""}
                {v.name}
              </option>
            ))}
          </Select>
          <Button size="icon" variant="outline" onClick={previewVoice} disabled={!script.default_voice_id} title="試聴">
            {previewing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </Button>
        </div>
        <label className="flex items-center gap-1 text-xs text-slate-600">
          速度
          <input
            type="range"
            min={0.7}
            max={1.2}
            step={0.05}
            value={script.voice_settings.speed}
            onChange={(e) => updateScript({ voice_settings: { ...script.voice_settings, speed: Number(e.target.value) } })}
          />
          <span className="w-8">{script.voice_settings.speed.toFixed(2)}</span>
        </label>
        <Button variant="success" onClick={() => generateAll()} disabled={generating}>
          🎙 {generating ? "生成中…" : "全カードの音声を一括作成"}
        </Button>
        <Button variant="outline" onClick={() => setBrushupOpen(true)} title="過去の通話から、分岐・よくある質問・セリフの改善案を AI が作ります">
          <Sparkles className="h-4 w-4 text-indigo-600" />
          AIスクリプトブラッシュアップ
        </Button>
        <Button variant="outline" onClick={() => setSimulateOpen(true)} title="お客様の返事を文字で入れて、どのカードに進むかを確かめます">
          <MessagesSquare className="h-4 w-4 text-emerald-600" />
          分岐をテスト
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => addNode("play_audio")}>
            <Plus className="h-3.5 w-3.5" />
            音声再生
          </Button>
          <Button variant="outline" size="sm" onClick={() => addNode("transfer")}>
            <Plus className="h-3.5 w-3.5" />
            代電
          </Button>
          <Button variant="outline" size="sm" onClick={() => addNode("hangup")}>
            <Plus className="h-3.5 w-3.5" />
            終話
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setSettingsOpen(true)} title="通話設定">
            <Settings2 className="h-4 w-4" />
          </Button>
          <Button onClick={save} disabled={saving || !dirty}>
            <Save className="h-4 w-4" />
            {saving ? "保存中…" : dirty ? "保存" : "保存済み"}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* キャンバス */}
        <div className="min-w-0 flex-1">
          <ReactFlow<CardNode>
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onPaneClick={() => setSelectedId(null)}
            deleteKeyCode={["Backspace", "Delete"]}
            onNodesDelete={(ns) => ns.forEach((n) => deleteNode(n.id))}
            fitView
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>

        {/* サイドパネル */}
        <div className="flex w-96 shrink-0 flex-col border-l bg-white">
          <div className="px-3 pt-2">
            <Tabs<"card" | "faq">
              value={panel}
              onChange={setPanel}
              items={[
                { value: "card", label: "カード編集" },
                { value: "faq", label: "よくある質問", count: faqs.length },
              ]}
            />
          </div>
          <div className="flex-1 overflow-y-auto p-4">
            {panel === "card" ? (
              selected ? (
                <NodeEditor
                  node={selected}
                  nodes={nodes}
                  isInitial={script.initial_node_id === selected.id}
                  stale={stale.has(selected.id)}
                  onChange={(p) => updateNode(selected.id, p)}
                  onSetInitial={() => updateScript({ initial_node_id: selected.id })}
                  onDuplicate={() => duplicateNode(selected)}
                  onDelete={() => deleteNode(selected.id)}
                  onGenerate={() => generateAll([selected.id])}
                  generating={generating}
                />
              ) : (
                <div className="space-y-3 text-sm text-slate-500">
                  <p>カードをクリックすると編集できます。</p>
                  <ul className="list-disc space-y-1 pl-5 text-xs">
                    <li>上部の「＋音声再生／代電／終話」でカードを追加</li>
                    <li>カード下部の反応ルート（●）から次のカードへドラッグして矢印をつなぐ</li>
                    <li>矢印を選択して Delete キーで削除</li>
                    <li>「その他」は、どのルートにも当てはまらない時の行き先です</li>
                    <li>ボイスを選んで「🎙 全カードの音声を一括作成」で電話用音声を生成</li>
                  </ul>
                </div>
              )
            ) : (
              <FaqEditor
                faqs={faqs}
                nodes={nodes}
                stale={stale}
                onChange={(next, changedId, textChanged) => {
                  setFaqs(next);
                  if (changedId && textChanged) setStale((s) => new Set(s).add(changedId));
                  touch();
                }}
                onDelete={(fid) => {
                  setFaqs((fs) => fs.filter((f) => f.id !== fid));
                  setDeletedFaqs((d) => [...d, fid]);
                  touch();
                }}
                onAdd={() => {
                  const f: ScriptFaq = {
                    id: newId(),
                    script_id: id,
                    title: "新しい質問",
                    keywords: [],
                    transcript_text: "",
                    audio_url: null,
                    post_action: "return_previous",
                    target_node_id: null,
                  };
                  setFaqs((fs) => [...fs, f]);
                  touch();
                }}
              />
            )}
          </div>
        </div>
      </div>

      <BrushupDialog
        open={brushupOpen}
        onClose={() => setBrushupOpen(false)}
        scriptId={id}
        nodes={nodes}
        faqs={faqs}
        dirty={dirty}
        onSave={save}
        onApply={applyBrushup}
      />

      <SimulateDialog
        open={simulateOpen}
        onClose={() => setSimulateOpen(false)}
        scriptId={id}
        initialNodeId={script.initial_node_id}
        nodes={nodes}
        faqs={faqs}
      />

      <Dialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="通話設定"
        footer={<Button onClick={() => setSettingsOpen(false)}>閉じる</Button>}
      >
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["max_total_sec", "通話全体の上限（秒）"],
              ["max_ai_sec", "AI対応の上限（秒）"],
              ["max_operator_sec", "オペレーター通話の上限（秒）"],
              ["no_response_timeout_sec", "無応答とみなす秒数"],
              ["max_timeout_retries", "無応答時の再生し直し回数"],
              ["ring_timeout_sec", "呼出タイムアウト（参考値）"],
            ] as const
          ).map(([k, label]) => (
            <Field key={k} label={label}>
              <Input
                type="number"
                value={script.settings?.[k] ?? DEFAULT_SCRIPT_SETTINGS[k]}
                onChange={(e) => updateScript({ settings: { ...DEFAULT_SCRIPT_SETTINGS, ...script.settings, [k]: Number(e.target.value) } })}
              />
            </Field>
          ))}
          <Field label="安定性 (stability)">
            <Input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={script.voice_settings.stability}
              onChange={(e) => updateScript({ voice_settings: { ...script.voice_settings, stability: Number(e.target.value) } })}
            />
          </Field>
          <Field label="類似度 (similarity_boost)">
            <Input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={script.voice_settings.similarity_boost}
              onChange={(e) => updateScript({ voice_settings: { ...script.voice_settings, similarity_boost: Number(e.target.value) } })}
            />
          </Field>
          <Field label="業種">
            <Input value={script.industry} onChange={(e) => updateScript({ industry: e.target.value })} />
          </Field>
        </div>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* カード編集パネル                                                       */
/* ------------------------------------------------------------------ */
function NodeEditor({
  node,
  nodes,
  isInitial,
  stale,
  onChange,
  onSetInitial,
  onDuplicate,
  onDelete,
  onGenerate,
  generating,
}: {
  node: ScriptNode;
  nodes: ScriptNode[];
  isInitial: boolean;
  stale: boolean;
  onChange: (p: Partial<ScriptNode>) => void;
  onSetInitial: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onGenerate: () => void;
  generating: boolean;
}) {
  const others = nodes.filter((n) => n.id !== node.id);
  const setExit = (exitId: string, p: Partial<ScriptExit>) => onChange({ exits: node.exits.map((e) => (e.id === exitId ? { ...e, ...p } : e)) });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant={isInitial ? "secondary" : "outline"} onClick={onSetInitial} disabled={isInitial}>
          <Star className="h-3.5 w-3.5" />
          {isInitial ? "開始カード" : "最初に再生する"}
        </Button>
        <Button size="sm" variant="outline" onClick={onDuplicate}>
          複製
        </Button>
        <Button size="sm" variant="ghost" onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5" />
          削除
        </Button>
      </div>
      <Field label="カードの種類">
        <Select
          value={node.node_type}
          onChange={(e) => {
            const t = e.target.value as ScriptNode["node_type"];
            onChange({
              node_type: t,
              exits: t === "play_audio" ? (node.exits.length ? node.exits : []) : [],
              fallback_node_id: t === "play_audio" ? node.fallback_node_id : null,
              append_hold_audio: t === "transfer" ? true : node.append_hold_audio,
            });
          }}
        >
          {Object.entries(NODE_TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="カード名">
        <Input value={node.name} onChange={(e) => onChange({ name: e.target.value })} />
      </Field>
      <Field label="読み上げる台本" hint="変更すると音声の再生成が必要になります">
        <Textarea rows={5} value={node.transcript_text} onChange={(e) => onChange({ transcript_text: e.target.value })} />
      </Field>
      <div className="flex items-center gap-2">
        {node.audio_url && !stale ? <AudioPlayer storageRef={node.audio_url} /> : <span className="text-xs text-amber-600">音声未生成</span>}
        <Button size="sm" variant="outline" onClick={onGenerate} disabled={generating || !node.transcript_text.trim()}>
          🎙 このカードだけ生成
        </Button>
      </div>
      <div className="space-y-2 rounded-md bg-slate-50 p-3">
        <Switch checked={node.allow_barge_in} onChange={(v) => onChange({ allow_barge_in: v })} label="相手が話したら再生を止める（バージイン）" />
        <Switch
          checked={node.append_hold_audio}
          onChange={(v) => onChange({ append_hold_audio: v })}
          label="末尾に60秒の保留（無音）を付ける"
        />
        <Field label="到達時に付けるステータス（見込み度）">
          <Select value={node.auto_tag ?? ""} onChange={(e) => onChange({ auto_tag: e.target.value || null })}>
            <option value="">なし</option>
            {RESULT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {node.node_type === "play_audio" && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div className="text-xs font-semibold text-slate-600">反応ルート（優先度順に判定 → 該当なしは AI 判定）</div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                onChange({
                  exits: [
                    ...node.exits,
                    { id: newId(), priority: node.exits.length + 1, label: "新しいルート", keywords: [], exclude_keywords: [], force_interrupt: false, target_node_id: null },
                  ],
                })
              }
            >
              <Plus className="h-3.5 w-3.5" />
              追加
            </Button>
          </div>
          <div className="space-y-2">
            {[...node.exits]
              .sort((a, b) => a.priority - b.priority)
              .map((e) => (
                <div key={e.id} className="space-y-2 rounded-md border border-slate-200 p-2">
                  <div className="flex gap-1">
                    <Input className="w-14" type="number" value={e.priority} onChange={(ev) => setExit(e.id, { priority: Number(ev.target.value) })} title="優先度" />
                    <Input value={e.label} onChange={(ev) => setExit(e.id, { label: ev.target.value })} />
                    <Button size="icon" variant="ghost" onClick={() => onChange({ exits: node.exits.filter((x) => x.id !== e.id) })} title="削除">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <Input
                    placeholder="反応キーワード（カンマ区切り）"
                    defaultValue={e.keywords.join(", ")}
                    onBlur={(ev) => setExit(e.id, { keywords: splitWords(ev.target.value) })}
                  />
                  <Input
                    placeholder="除外キーワード（カンマ区切り）"
                    defaultValue={e.exclude_keywords.join(", ")}
                    onBlur={(ev) => setExit(e.id, { exclude_keywords: splitWords(ev.target.value) })}
                  />
                  <div className="flex items-center gap-2">
                    <Select value={e.target_node_id ?? ""} onChange={(ev) => setExit(e.id, { target_node_id: ev.target.value || null })}>
                      <option value="">行き先：未接続</option>
                      {others.map((o) => (
                        <option key={o.id} value={o.id}>
                          → {o.name}
                        </option>
                      ))}
                    </Select>
                    <label className="flex shrink-0 items-center gap-1 text-[11px] text-slate-600" title="再生中でもこのキーワードで即座に移動">
                      <input type="checkbox" checked={e.force_interrupt} onChange={(ev) => setExit(e.id, { force_interrupt: ev.target.checked })} />
                      強制割込
                    </label>
                  </div>
                </div>
              ))}
            <Field label="その他（どれにも当てはまらない時）">
              <Select value={node.fallback_node_id ?? ""} onChange={(e) => onChange({ fallback_node_id: e.target.value || null })}>
                <option value="">もう一度聞き直す</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    → {o.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
      )}
      {node.node_type === "transfer" && (
        <p className="flex items-start gap-1 rounded-md bg-emerald-50 p-2 text-xs text-emerald-800">
          <Phone className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          このカードに到達すると、オペレーター画面に「📞 電話を代わる」通知が出ます。保留音の間に誰も代わらなければ自動で終話します。
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* よくある質問パネル                                                     */
/* ------------------------------------------------------------------ */
function FaqEditor({
  faqs,
  nodes,
  stale,
  onChange,
  onDelete,
  onAdd,
}: {
  faqs: ScriptFaq[];
  nodes: ScriptNode[];
  stale: Set<string>;
  onChange: (next: ScriptFaq[], changedId?: string, textChanged?: boolean) => void;
  onDelete: (id: string) => void;
  onAdd: () => void;
}) {
  const set = (fid: string, p: Partial<ScriptFaq>) =>
    onChange(
      faqs.map((f) => (f.id === fid ? { ...f, ...p } : f)),
      fid,
      "transcript_text" in p,
    );
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">
        相手がどのカードの途中でも質問してきた時に割り込んで答えるカードです。キーワードに一致するか、AI が質問と判定すると再生されます。
      </p>
      {faqs.map((f) => (
        <div key={f.id} className="space-y-2 rounded-md border border-slate-200 p-3">
          <div className="flex gap-1">
            <Input value={f.title} onChange={(e) => set(f.id, { title: e.target.value })} />
            <Button size="icon" variant="ghost" onClick={() => onDelete(f.id)} title="削除">
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
          <Input
            placeholder="キーワード（カンマ区切り）例: 料金, いくら, 費用"
            defaultValue={f.keywords.join(", ")}
            onBlur={(e) => set(f.id, { keywords: splitWords(e.target.value) })}
          />
          <Textarea rows={3} placeholder="回答の台本" value={f.transcript_text} onChange={(e) => set(f.id, { transcript_text: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <Select value={f.post_action} onChange={(e) => set(f.id, { post_action: e.target.value as ScriptFaq["post_action"] })}>
              <option value="return_previous">回答後：元のカードに戻る</option>
              <option value="transfer">回答後：オペレーターへ代電</option>
              <option value="goto_node">回答後：指定カードへ</option>
            </Select>
            {f.post_action === "goto_node" && (
              <Select value={f.target_node_id ?? ""} onChange={(e) => set(f.id, { target_node_id: e.target.value || null })}>
                <option value="">カードを選択</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
          {f.audio_url && !stale.has(f.id) ? <AudioPlayer storageRef={f.audio_url} /> : <span className="text-xs text-amber-600">音声未生成</span>}
        </div>
      ))}
      <Button variant="outline" className="w-full" onClick={onAdd}>
        <Plus className="h-4 w-4" />
        質問カードを追加
      </Button>
    </div>
  );
}

function splitWords(s: string): string[] {
  return s
    .split(/[,、，]/)
    .map((x) => x.trim())
    .filter(Boolean);
}
