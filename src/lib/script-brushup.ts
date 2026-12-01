import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { STATUS_LABELS } from "./constants";
import type {
  BrushupNext,
  BrushupProposal,
  BrushupProposalKind,
  BrushupResult,
  BrushupStats,
  ScriptExit,
  ScriptFaq,
  ScriptNode,
  TranscriptEntry,
} from "./types";

/**
 * AIスクリプトブラッシュアップ
 * 過去の通話の文字起こしを AI（Claude）に読ませ、
 *   - 人（オペレーター）が対応していた質問・反応のうち、録音で答えられるもの
 *   - どの分岐にも当てはまらず、切られたり引き継ぎになったりした反応
 *   - アポにつながったセリフ・つながらなかったセリフ
 * を見つけて、スクリプトの改善案（よくある質問の追加・分岐の追加・キーワードの追加・セリフの修正）を作る。
 * 改善案は保存するだけで、スクリプトへの反映は管理者が画面で選んで行う。
 */

const MODEL = process.env.ANTHROPIC_BRUSHUP_MODEL || "claude-opus-5-5";
/** AI に渡す通話記録の上限（文字数）。多いほど精度は上がるが料金も増える */
const MAX_DIGEST_CHARS = Number(process.env.BRUSHUP_MAX_CHARS) || 150_000;
const MAX_CALL_CHARS = 3_000;
const MAX_CALLS_FETCHED = 600;
export const MIN_CALLS = 5;

interface CallRow {
  id: string;
  transcript_full: TranscriptEntry[] | null;
  result_status: string | null;
  handoff_status: string;
  end_reason: string | null;
  duration_sec: number;
  operator_talk_sec: number;
}

type Category = "transferred" | "appointment" | "lost" | "transfer_failed" | "other";

function categorize(c: CallRow): Category {
  if (c.result_status === "appointment") return "appointment";
  if (c.handoff_status === "transferred") return "transferred";
  if (c.handoff_status === "transfer_failed") return "transfer_failed";
  if (c.end_reason === "customer_hangup") return "lost";
  return "other";
}

/* ------------------------------------------------------------------ */
/* スクリプトの参照名（N1, N1-E2, F1）                                     */
/* AI には短い参照名で渡し、返ってきた参照名をサーバーで UUID に戻す          */
/* ------------------------------------------------------------------ */

interface RefMap {
  nodeRef: Map<string, string>; // uuid -> N1
  nodeId: Map<string, string>; // N1 -> uuid
  exitId: Map<string, { nodeId: string; exitId: string }>; // N1-E2 -> ids
  faqRef: Map<string, string>; // uuid -> F1
  faqId: Map<string, string>; // F1 -> uuid
  faqByText: Map<string, string>; // 回答文 -> F1（文字起こしの AI 発話がどの FAQ か調べる）
}

function buildRefs(nodes: ScriptNode[], faqs: ScriptFaq[]): RefMap {
  const m: RefMap = { nodeRef: new Map(), nodeId: new Map(), exitId: new Map(), faqRef: new Map(), faqId: new Map(), faqByText: new Map() };
  const sorted = [...nodes].sort((a, b) => a.position_y - b.position_y || a.position_x - b.position_x);
  sorted.forEach((n, i) => {
    const ref = `N${i + 1}`;
    m.nodeRef.set(n.id, ref);
    m.nodeId.set(ref, n.id);
    (n.exits ?? []).forEach((e, j) => m.exitId.set(`${ref}-E${j + 1}`, { nodeId: n.id, exitId: e.id }));
  });
  faqs.forEach((f, i) => {
    const ref = `F${i + 1}`;
    m.faqRef.set(f.id, ref);
    m.faqId.set(ref, f.id);
    if (f.transcript_text.trim()) m.faqByText.set(f.transcript_text.trim(), ref);
  });
  return m;
}

const TYPE_JA: Record<ScriptNode["node_type"], string> = { play_audio: "音声再生", transfer: "オペレーターへ代電", hangup: "終話" };
const POST_JA: Record<ScriptFaq["post_action"], string> = { return_previous: "元のカードに戻る", transfer: "オペレーターへ代電", goto_node: "指定カードへ" };

function describeScript(initialNodeId: string | null, nodes: ScriptNode[], faqs: ScriptFaq[], r: RefMap): string {
  const ref = (id: string | null) => (id ? (r.nodeRef.get(id) ?? "（不明）") : "（未設定）");
  const lines: string[] = ["## カード"];
  const sorted = [...nodes].sort((a, b) => a.position_y - b.position_y || a.position_x - b.position_x);
  for (const n of sorted) {
    const k = r.nodeRef.get(n.id)!;
    lines.push(`### ${k}「${n.name || "無題"}」(${TYPE_JA[n.node_type]})${n.id === initialNodeId ? " ※開始カード" : ""}`);
    lines.push(`セリフ: ${n.transcript_text || "（未入力）"}`);
    if (n.auto_tag) lines.push(`このカードに来たら結果を「${STATUS_LABELS[n.auto_tag as keyof typeof STATUS_LABELS] ?? n.auto_tag}」にする`);
    (n.exits ?? []).forEach((e: ScriptExit, j) => {
      lines.push(
        `- 反応ルート ${k}-E${j + 1}「${e.label}」 キーワード: ${e.keywords?.length ? e.keywords.join("、") : "（なし）"}` +
          `${e.exclude_keywords?.length ? ` 除外: ${e.exclude_keywords.join("、")}` : ""} → ${ref(e.target_node_id)}`,
      );
    });
    if (n.node_type === "play_audio") lines.push(`- どれにも当てはまらないとき → ${ref(n.fallback_node_id)}`);
  }
  lines.push("", "## よくある質問（どのカードの途中でも、キーワードに当たれば回答を流す）");
  if (faqs.length === 0) lines.push("（なし）");
  for (const f of faqs) {
    const k = r.faqRef.get(f.id)!;
    lines.push(
      `- ${k}「${f.title}」 キーワード: ${f.keywords?.length ? f.keywords.join("、") : "（なし）"} / 回答: ${f.transcript_text || "（未入力）"} / 回答後: ${POST_JA[f.post_action]}${f.post_action === "goto_node" ? ` ${ref(f.target_node_id)}` : ""}`,
    );
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* 通話記録を AI に渡す形にまとめる                                         */
/* ------------------------------------------------------------------ */

const RESULT_JA: Record<string, string> = { ...STATUS_LABELS };
const HANDOFF_JA: Record<string, string> = {
  not_triggered: "なし",
  triggered_unanswered: "要求したがつながらず",
  transferred: "オペレーターが代わった",
  transfer_failed: "オペレーターが出ず終話",
  direct_connected: "最初からオペレーター",
};
const END_JA: Record<string, string> = {
  normal: "通常終了",
  no_answer_timeout: "未応答",
  invalid_number: "番号不正",
  robot: "留守電",
  customer_hangup: "相手が切った",
};

function digestCall(no: number, c: CallRow, r: RefMap): string {
  const head = `### 通話${no}（結果: ${c.result_status ? (RESULT_JA[c.result_status] ?? c.result_status) : "未入力"} / 引き継ぎ: ${HANDOFF_JA[c.handoff_status] ?? c.handoff_status} / 終了: ${c.end_reason ? (END_JA[c.end_reason] ?? c.end_reason) : "不明"} / ${c.duration_sec}秒）`;
  const out: string[] = [head];
  for (const e of c.transcript_full ?? []) {
    const text = (e.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (e.role === "ai") {
      const k = e.node_id ? r.nodeRef.get(e.node_id) : r.faqByText.get(text);
      out.push(`AI${k ? `[${k}]` : ""}: ${text}`);
    } else if (e.role === "customer") out.push(`顧客: ${text}`);
    else if (e.role === "operator") out.push(`オペ: ${text}`);
    else out.push(`（${text}）`);
  }
  let s = out.join("\n");
  if (s.length > MAX_CALL_CHARS) s = `${s.slice(0, MAX_CALL_CHARS)}\n（以下省略）`;
  return s;
}

/** 分析に使う通話を集め、AI に渡す文章と集計を作る */
export async function collectCalls(db: SupabaseClient, scriptId: string, days: number) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const { data, error } = await db
    .from("call_records")
    .select("id,transcript_full,result_status,handoff_status,end_reason,duration_sec,operator_talk_sec")
    .eq("script_id", scriptId)
    .eq("ai_mode", "ai_hybrid")
    .eq("connection_status", "connected")
    .not("ended_at", "is", null)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(MAX_CALLS_FETCHED);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as CallRow[];
  // 顧客が何か話した通話だけを使う（留守電・無言は分析しても意味がない）
  const usable = rows.filter((c) => c.end_reason !== "robot" && (c.transcript_full ?? []).some((e) => e.role === "customer" && e.text?.trim()));

  const stats: BrushupStats = {
    days,
    total_calls: usable.length,
    analyzed_calls: 0, // AI に渡した件数（analyzeCalls で入る）
    appointments: usable.filter((c) => c.result_status === "appointment").length,
    transferred: usable.filter((c) => c.handoff_status === "transferred").length,
    transfer_failed: usable.filter((c) => c.handoff_status === "transfer_failed").length,
    hung_up_during_ai: usable.filter((c) => c.end_reason === "customer_hangup" && c.handoff_status !== "transferred").length,
  };

  return { calls: usable, stats };
}

/** 引き継ぎ（人が対応）・アポ・途中で切られた通話を優先し、種類が偏らないよう順番に、上限の文字数まで取る */
function pickDigests(calls: CallRow[], r: RefMap): string[] {
  const buckets: Record<Category, CallRow[]> = { transferred: [], appointment: [], lost: [], transfer_failed: [], other: [] };
  for (const c of calls) buckets[categorize(c)].push(c);
  const order: Category[] = ["transferred", "appointment", "lost", "transfer_failed", "other"];
  const out: string[] = [];
  let budget = MAX_DIGEST_CHARS;
  let progress = true;
  while (progress) {
    progress = false;
    for (const cat of order) {
      const c = buckets[cat].shift();
      if (!c) continue;
      progress = true;
      const d = digestCall(out.length + 1, c, r);
      if (d.length > budget) continue;
      budget -= d.length;
      out.push(d);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* AI への依頼                                                           */
/* ------------------------------------------------------------------ */

const SYSTEM = `あなたは日本の B2B テレアポ（電話営業）のスクリプト改善の専門家です。
AI が録音音声で話し、相手の反応に応じて分岐し、必要なときだけオペレーター（人）に代わる「AIハイブリッド架電」のスクリプトを、実際の通話記録をもとに改善します。

# 目的
1. アポ獲得数を最大にする。
2. 人が対応する範囲を最小限にする。録音の回答で対応できる質問・反応は、録音で対応できるようにする。

# スクリプトの動き方
- カードは3種類。「音声再生」はセリフを流して相手の反応を待つ。「オペレーターへ代電」はオペレーターに代わる。「終話」は締めのセリフを流して切る。
- 音声再生カードには反応ルートがある。相手の発話にキーワード（部分一致）が含まれると、そのルートの行き先カードへ進む。キーワードで決まらなければ AI が意図を分類し、それでも当てはまらなければ「どれにも当てはまらないとき」の行き先へ進む。
- よくある質問は、どのカードの途中でも、相手の発話にキーワードが含まれれば回答を流し、回答後は「元のカードに戻る／代電／指定カードへ」のどれかをする。
- 文字起こしの「オペ:」はオペレーターの発話。オペレーターが答えていた内容は、録音で答えられる候補になる。「（判定: ○○）」はどのルートに進んだか。

# 改善案の種類（kind）
- add_faq: よくある質問を追加する。label=質問の題名、keywords=相手が言いそうな言葉、text=回答のセリフ、next=回答後の動き（return_previous / transfer / goto_node / hangup）、goto_node なら target_node に行き先カード。
- add_route: 既存の音声再生カード（node）に反応ルートを追加する。label=ルート名、keywords、next=行き先（goto_node / transfer / hangup / new_card）。new_card なら新しいカードを作り、new_card_name と text（そのカードのセリフ）を入れる。new_card_inherit=true なら新しいカードの後の分岐は元のカードと同じルートを引き継ぐ。false ならルートなしで作り（後の改善案でルートを足す）、想定外の返事はオペレーターへ代わる。new_card_type は通常 play_audio、締めのカードなら hangup。new_card_tag はそのカードに来たら付ける結果（日程確定なら appointment）。exit に既存のルート（N1-E2 など）を指定すると、新しいルートは足さずに、そのルートの行き先を変える（例: 今は代電している「興味あり」を、日程の打診カードへ向ける）。
- add_rebuttal: 既存のお断りの反応ルート（exit）に、1回だけの切り返しを入れる。text=切り返しのセリフ、new_card_name=カード名。反映すると、そのルートの行き先が新しい切り返しカードに変わる。切り返しカードの後は元のカードと同じルートが引き継がれ、もう一度断られたら元の行き先（終話など）へ進む。「二度とかけないで」「迷惑」のようなはっきりしたお断りは、切り返さずに元の行き先へ進むルートが自動で付く。
- add_keywords: 既存の反応ルート（exit）かよくある質問（faq）にキーワードを足す。取りこぼしている言い回しがあるとき。
- edit_text: 既存のカード（node）かよくある質問（faq）のセリフを書き換える。text に書き換え後の全文。

# 断り文句（OUT）への切り返し
- 通話記録で多いお断り（「忙しい」「間に合ってる」「必要ない」「資料だけ送って」など）ごとに、相手の言葉を受け止めてから、短く価値を伝え、次の一歩（日程の打診や担当者への取り次ぎ）を軽く提案する切り返しを作る。
- 既存のお断りルートがあるなら add_rebuttal、なければ add_route（next=new_card、new_card_inherit=true）で作る。
- 切り返しは1回だけ。しつこくしない。うそ・誇張・不安をあおる表現は使わない。

# アポ獲得まで AI で行う流れ
- 前向きな反応（「詳しく聞きたい」「話を聞いてもいい」など）の後、今は人に代わっているなら、録音カードで日程の確定まで進める流れを提案してよい。既存の前向きなルートがあるなら、add_route の exit にそのルートを指定して行き先を変える。
- 新しく作るカードには new_card_key に仮の名前（NEW1、NEW2…）を付ける。後の改善案で、そのカードを node_key（対象カード）や target_key（行き先）に指定して、カードをつなげられる。改善案は、作るカードが先に来る順に並べる。
- 流れの例: 前向きな反応 → NEW1「日程の打診」（例:「今週と来週でしたら、どちらがご都合よろしいですか？」のように2択で聞く）→ NEW2「時間帯の確認」（「午前と午後でしたら」など）→ NEW3「日程の確定」。
- 流れのカードは new_card_inherit=false にする（元のカードのルートを引き継がない。想定外の返事はオペレーターへ代わる）。
- 日程の確定カードは new_card_type=hangup、new_card_tag=appointment にし、「ありがとうございます。それではお伝えいただいた日時で承りました。改めて担当よりご連絡いたします。」のように、日時を言い直さない汎用のセリフにする（相手が言った日時は終話後に文字起こしから自動で読み取る）。
- 相手が具体的な日時を言わない、担当者の確認が必要、条件の相談などは人に代わる（transfer）。

# ルール
- 根拠は必ず通話記録に置く。evidence_count はその改善案が関係する通話の件数、examples は実際の顧客の発話（そのまま、最大5つ）。記録にない推測だけの改善案は出さない。
- 回答に使う事実（料金・機能・実績・会社情報など）は、スクリプトか、オペレーターが通話で実際に話した内容だけを使う。それ以外の事実を書く必要があるときは「【要確認：○○】」と書き、needs_fact_check を true にする。事実を作らない。
- セリフは電話で聞いて分かる丁寧な話し言葉で、1つ120文字以内を目安に短く。誇張や断定的な表現（必ず・絶対・業界No.1など）は使わない。特定商取引法に沿い、断られたら引き下がる。
- 個別の見積もり、込み入った相談、クレームは人に代わる（transfer）。それ以外で、オペレーターが毎回同じように答えている質問は録音にする。
- キーワードは短い言葉にする（例:「いくら」「料金」「費用」）。他のルートとぶつかりやすい言葉（「はい」だけ等）は避ける。
- 参照名（N1、N1-E2、F1）はスクリプトに書かれているものだけを使う。新しく作るカードは new_card_key の名前（NEW1 など）で参照する。使わない欄は null か空の配列にする。
- 効果の大きい順に並べ、最大20件まで。効果が小さいものは出さない。
- summary は管理者向けに日本語で3〜5文。findings は通話記録から分かった重要な傾向（最大6件）。`;

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "findings", "proposals"],
  properties: {
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "detail"],
        properties: { title: { type: "string" }, detail: { type: "string" } },
      },
    },
    proposals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "kind",
          "title",
          "reason",
          "evidence_count",
          "examples",
          "expected_effect",
          "needs_fact_check",
          "node",
          "exit",
          "faq",
          "label",
          "keywords",
          "text",
          "next",
          "target_node",
          "new_card_name",
          "new_card_key",
          "new_card_type",
          "new_card_tag",
          "new_card_inherit",
        ],
        properties: {
          kind: { type: "string", enum: ["add_faq", "add_route", "add_rebuttal", "add_keywords", "edit_text"] },
          title: { type: "string", description: "改善案の短い見出し" },
          reason: { type: "string", description: "なぜ必要か（通話記録の根拠）" },
          evidence_count: { type: "integer" },
          examples: { type: "array", items: { type: "string" } },
          expected_effect: { type: "string", description: "期待される効果（引き継ぎが減る、切られにくくなる等）" },
          needs_fact_check: { type: "boolean" },
          node: { ...nullableString, description: "対象カードの参照名（N1、または新しく作るカードの NEW1 など）" },
          exit: { ...nullableString, description: "対象の反応ルートの参照名（N1-E2 など）" },
          faq: { ...nullableString, description: "対象のよくある質問の参照名（F1 など）" },
          label: nullableString,
          keywords: { type: "array", items: { type: "string" } },
          text: nullableString,
          next: { anyOf: [{ type: "string", enum: ["return_previous", "transfer", "hangup", "goto_node", "new_card"] }, { type: "null" }] },
          target_node: { ...nullableString, description: "行き先カードの参照名（next が goto_node のとき。新しく作るカードなら NEW1 など）" },
          new_card_name: nullableString,
          new_card_key: { ...nullableString, description: "新しく作るカードの仮の名前（NEW1 など）" },
          new_card_type: { anyOf: [{ type: "string", enum: ["play_audio", "hangup"] }, { type: "null" }] },
          new_card_tag: { anyOf: [{ type: "string", enum: ["appointment", "callback", "send_materials", "absent", "ng"] }, { type: "null" }] },
          new_card_inherit: { type: "boolean", description: "true: 元のカードの反応ルートを引き継ぐ／false: 引き継がず、想定外はオペレーターへ" },
        },
      },
    },
  },
} as const;

interface RawProposal {
  kind: BrushupProposalKind;
  title: string;
  reason: string;
  evidence_count: number;
  examples: string[];
  expected_effect: string;
  needs_fact_check: boolean;
  node: string | null;
  exit: string | null;
  faq: string | null;
  label: string | null;
  keywords: string[];
  text: string | null;
  next: BrushupNext | null;
  target_node: string | null;
  new_card_name: string | null;
  new_card_key: string | null;
  new_card_type: "play_audio" | "hangup" | null;
  new_card_tag: BrushupProposal["new_card_tag"];
  new_card_inherit: boolean;
}

const clean = (s: unknown) => (typeof s === "string" ? s.trim() : "");
const words = (a: unknown) => (Array.isArray(a) ? [...new Set(a.map(clean).filter(Boolean))].slice(0, 20) : []);

/** AI の参照名を UUID に戻す。見つからない参照は null にする（画面で「反映できない」と表示） */
const NEW_KEY = /^NEW\d+$/i;
const key = (s: string | null) => (s && NEW_KEY.test(s.trim()) ? s.trim().toUpperCase() : null);

function resolve(p: RawProposal, r: RefMap): BrushupProposal {
  const exit = p.exit ? r.exitId.get(p.exit.trim()) : undefined;
  return {
    kind: p.kind,
    title: clean(p.title),
    reason: clean(p.reason),
    evidence_count: Number.isFinite(p.evidence_count) ? Math.max(0, Math.round(p.evidence_count)) : 0,
    examples: words(p.examples).slice(0, 5),
    expected_effect: clean(p.expected_effect),
    needs_fact_check: !!p.needs_fact_check || /【要確認/.test(p.text ?? ""),
    node_id: (p.node ? r.nodeId.get(p.node.trim()) : undefined) ?? exit?.nodeId ?? null,
    exit_id: exit?.exitId ?? null,
    faq_id: (p.faq ? r.faqId.get(p.faq.trim()) : undefined) ?? null,
    label: clean(p.label) || null,
    keywords: words(p.keywords),
    text: clean(p.text) || null,
    next: p.next ?? null,
    target_node_id: (p.target_node ? r.nodeId.get(p.target_node.trim()) : undefined) ?? null,
    new_card_name: clean(p.new_card_name) || null,
    new_card_key: key(p.new_card_key),
    node_key: key(p.node),
    target_key: key(p.target_node),
    new_card_type: p.new_card_type === "hangup" ? "hangup" : p.new_card_type === "play_audio" ? "play_audio" : null,
    new_card_tag: p.new_card_tag ?? null,
    new_card_inherit: p.new_card_inherit !== false,
  };
}

/** 通話記録を AI に分析させ、改善案を返す */
export async function analyzeCalls(input: {
  scriptName: string;
  initialNodeId: string | null;
  nodes: ScriptNode[];
  faqs: ScriptFaq[];
  calls: CallRow[];
  stats: BrushupStats;
}): Promise<BrushupResult> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY が設定されていません");
  const refs = buildRefs(input.nodes, input.faqs);
  const digests = pickDigests(input.calls, refs);
  const s = input.stats;
  s.analyzed_calls = digests.length;
  const user = [
    `# スクリプト「${input.scriptName}」`,
    describeScript(input.initialNodeId, input.nodes, input.faqs, refs),
    "",
    `# 通話記録（直近${s.days}日・つながった通話 ${s.total_calls}件のうち ${digests.length}件。アポ ${s.appointments}件 / オペレーターが代わった ${s.transferred}件 / 代電したがオペレーターが出なかった ${s.transfer_failed}件 / AI対応中に切られた ${s.hung_up_during_ai}件）`,
    ...digests,
    "",
    "上の通話記録を分析し、スクリプトの改善案を出してください。",
  ].join("\n");

  const client = new Anthropic({ timeout: 12 * 60 * 1000, maxRetries: 1 });
  const res = await client.beta.messages
    .stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: user }],
    })
    .finalMessage();

  if (res.stop_reason === "refusal") throw new Error("AI が分析を断りました。通話記録の内容を確認してください");
  if (res.stop_reason === "max_tokens") throw new Error("AI の出力が長すぎて途中で切れました。もう一度実行してください");
  const text = res.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let parsed: { summary?: string; findings?: { title: string; detail: string }[]; proposals?: RawProposal[] };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("AI の分析結果を読み取れませんでした。もう一度実行してください");
  }
  return {
    summary: clean(parsed.summary),
    findings: (parsed.findings ?? []).map((f) => ({ title: clean(f.title), detail: clean(f.detail) })).filter((f) => f.title),
    proposals: (parsed.proposals ?? []).slice(0, 20).map((p) => resolve(p, refs)),
  };
}
