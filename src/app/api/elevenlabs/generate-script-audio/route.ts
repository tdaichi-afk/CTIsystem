import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { mulawSilence, mulawToWav } from "@/lib/mulaw";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  scriptId: string;
  voiceId: string;
  speed?: number;
  stability?: number;
  similarityBoost?: number;
  nodeIds?: string[];
}

interface Target {
  kind: "node" | "faq";
  id: string;
  text: string;
  appendHold: boolean;
}

const CONCURRENCY = 4;

async function tts(voiceId: string, text: string, s: { speed: number; stability: number; similarityBoost: number }): Promise<Buffer> {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=ulaw_8000`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": process.env.ELEVENLABS_API_KEY!,
        "Content-Type": "application/json",
        Accept: "audio/basic",
      },
      body: JSON.stringify({
        text,
        model_id: "eleven_multilingual_v2",
        voice_settings: {
          stability: s.stability,
          similarity_boost: s.similarityBoost,
          speed: Math.min(1.2, Math.max(0.7, s.speed)),
        },
      }),
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    throw new Error(`ElevenLabs TTS エラー (${res.status}): ${await res.text()}`);
  }
  throw new Error("ElevenLabs TTS が混雑しています。時間をおいて再実行してください。");
}

export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!process.env.ELEVENLABS_API_KEY) {
    return NextResponse.json({ error: "ELEVENLABS_API_KEY が未設定です" }, { status: 500 });
  }
  const body = (await req.json()) as Body;
  if (!body.scriptId || !body.voiceId) {
    return NextResponse.json({ error: "scriptId と voiceId は必須です" }, { status: 400 });
  }
  const settings = {
    speed: body.speed ?? 1.05,
    stability: body.stability ?? 0.5,
    similarityBoost: body.similarityBoost ?? 0.75,
  };
  const db = getAdminSupabase();

  const [{ data: nodes, error: e1 }, { data: faqs, error: e2 }] = await Promise.all([
    db.from("script_nodes").select("id,node_type,transcript_text,append_hold_audio").eq("script_id", body.scriptId),
    db.from("script_faqs").select("id,transcript_text").eq("script_id", body.scriptId),
  ]);
  if (e1 || e2) return NextResponse.json({ error: (e1 ?? e2)!.message }, { status: 500 });

  const filter = body.nodeIds && body.nodeIds.length ? new Set(body.nodeIds) : null;
  const targets: Target[] = [];
  for (const n of nodes ?? []) {
    if (filter && !filter.has(n.id)) continue;
    if (!n.transcript_text?.trim()) continue;
    targets.push({
      kind: "node",
      id: n.id,
      text: n.transcript_text,
      appendHold: n.node_type === "transfer" || n.append_hold_audio === true,
    });
  }
  for (const f of faqs ?? []) {
    if (filter && !filter.has(f.id)) continue;
    if (!f.transcript_text?.trim()) continue;
    targets.push({ kind: "faq", id: f.id, text: f.transcript_text, appendHold: false });
  }

  const results: { id: string; kind: string; ok: boolean; error?: string; audio_url?: string }[] = [];
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const t = targets[cursor++];
      try {
        let audio = await tts(body.voiceId, t.text, settings);
        if (t.appendHold) audio = Buffer.concat([audio, mulawSilence()]);
        const wav = mulawToWav(audio);
        const path = `${body.scriptId}/${t.kind}-${t.id}.wav`;
        const up = await db.storage.from("script-audios").upload(path, wav, { contentType: "audio/wav", upsert: true });
        if (up.error) throw new Error(up.error.message);
        const table = t.kind === "node" ? "script_nodes" : "script_faqs";
        // audio_url には Storage パスと生成時刻を保存（再生時は署名付きURLを発行）
        const audioUrl = `script-audios/${path}?v=${Date.now()}`;
        const { error } = await db
          .from(table)
          .update({ mulaw_base64_cache: audio.toString("base64"), audio_url: audioUrl })
          .eq("id", t.id);
        if (error) throw new Error(error.message);
        results.push({ id: t.id, kind: t.kind, ok: true, audio_url: audioUrl });
      } catch (e) {
        results.push({ id: t.id, kind: t.kind, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));

  await db
    .from("scripts")
    .update({
      default_voice_id: body.voiceId,
      voice_settings: { speed: settings.speed, stability: settings.stability, similarity_boost: settings.similarityBoost },
    })
    .eq("id", body.scriptId);

  const failed = results.filter((r) => !r.ok);
  return NextResponse.json({ total: targets.length, succeeded: results.length - failed.length, failed, results });
}
