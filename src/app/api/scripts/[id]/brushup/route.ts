import { NextResponse, after } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { MIN_CALLS, analyzeCalls, collectCalls } from "@/lib/script-brushup";
import type { ScriptFaq, ScriptNode } from "@/lib/types";

export const dynamic = "force-dynamic";
// 分析は数分かかるため、応答を返した後に続ける（Vercel Pro の上限まで）
export const maxDuration = 800;

/** これより古い「分析中」は、途中で止まったものとして扱う */
const STALE_MS = 15 * 60 * 1000;
const DAYS = [30, 60, 90, 180];

const missingTable = (code?: string) => code === "42P01" || code === "PGRST205";
const MIGRATION_HINT = "AIスクリプトブラッシュアップ用のテーブルがありません。Supabase で supabase/migrations/0005_script_brushup.sql を実行してください";

/** 最新の分析結果 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const db = getAdminSupabase();
  const { data, error } = await db
    .from("script_brushup_runs")
    .select("id,script_id,status,params,stats,result,error,created_at,finished_at")
    .eq("script_id", id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (missingTable(error.code)) return NextResponse.json({ run: null, setup_required: MIGRATION_HINT });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (data && data.status === "running" && Date.now() - new Date(data.created_at).getTime() > STALE_MS) {
    data.status = "failed";
    data.error = "分析が時間内に終わりませんでした。もう一度実行してください";
  }
  return NextResponse.json({ run: data ?? null });
}

/** 分析を始める（結果は GET で取りに来る） */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const { id } = await params;
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "ANTHROPIC_API_KEY が設定されていません" }, { status: 500 });
  }
  const body = (await req.json().catch(() => ({}))) as { days?: number };
  const days = DAYS.includes(Number(body.days)) ? Number(body.days) : 60;
  const db = getAdminSupabase();

  const { data: running, error: re } = await db
    .from("script_brushup_runs")
    .select("id,created_at")
    .eq("script_id", id)
    .eq("status", "running")
    .gte("created_at", new Date(Date.now() - STALE_MS).toISOString())
    .limit(1)
    .maybeSingle();
  if (re) {
    if (missingTable(re.code)) return NextResponse.json({ error: MIGRATION_HINT }, { status: 500 });
    return NextResponse.json({ error: re.message }, { status: 500 });
  }
  if (running) return NextResponse.json({ error: "このスクリプトは分析中です。終わるまでお待ちください", run_id: running.id }, { status: 409 });

  const [{ data: script, error: se }, { data: nodes, error: ne }, { data: faqs, error: fe }] = await Promise.all([
    db.from("scripts").select("id,name,initial_node_id").eq("id", id).maybeSingle(),
    db.from("script_nodes").select("id,script_id,node_type,name,transcript_text,auto_tag,position_x,position_y,exits,fallback_node_id").eq("script_id", id),
    db.from("script_faqs").select("id,script_id,title,keywords,transcript_text,post_action,target_node_id").eq("script_id", id),
  ]);
  const le = se ?? ne ?? fe;
  if (le) return NextResponse.json({ error: le.message }, { status: 500 });
  if (!script) return NextResponse.json({ error: "スクリプトが見つかりません" }, { status: 404 });

  let collected: Awaited<ReturnType<typeof collectCalls>>;
  try {
    collected = await collectCalls(db, id, days);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (collected.calls.length < MIN_CALLS) {
    return NextResponse.json(
      { error: `分析できる通話が足りません（直近${days}日で ${collected.calls.length}件。AIハイブリッドでつながり、相手が話した通話が ${MIN_CALLS}件以上必要です）` },
      { status: 400 },
    );
  }

  const { data: run, error: ie } = await db
    .from("script_brushup_runs")
    .insert({ script_id: id, status: "running", params: { days }, stats: collected.stats, created_by: auth.user.id })
    .select("id")
    .single();
  if (ie) return NextResponse.json({ error: missingTable(ie.code) ? MIGRATION_HINT : ie.message }, { status: 500 });

  after(async () => {
    try {
      const result = await analyzeCalls({
        scriptName: script.name as string,
        initialNodeId: (script.initial_node_id as string | null) ?? null,
        nodes: (nodes ?? []) as ScriptNode[],
        faqs: (faqs ?? []) as ScriptFaq[],
        calls: collected.calls,
        stats: collected.stats,
      });
      await db
        .from("script_brushup_runs")
        .update({ status: "done", result, stats: collected.stats, finished_at: new Date().toISOString() })
        .eq("id", run.id);
    } catch (e) {
      console.error("[brushup] failed", e);
      await db
        .from("script_brushup_runs")
        .update({ status: "failed", error: e instanceof Error ? e.message : String(e), finished_at: new Date().toISOString() })
        .eq("id", run.id);
    }
  });

  return NextResponse.json({ run_id: run.id, stats: collected.stats });
}
