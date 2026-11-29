import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

interface ElevenVoice {
  voice_id: string;
  name: string;
  category?: string;
  preview_url?: string | null;
}

export async function GET() {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  if (!process.env.ELEVENLABS_API_KEY) {
    return NextResponse.json({ error: "ELEVENLABS_API_KEY が未設定です" }, { status: 500 });
  }
  const res = await fetch("https://api.elevenlabs.io/v1/voices", {
    headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY },
    cache: "no-store",
  });
  if (!res.ok) {
    return NextResponse.json({ error: `ElevenLabs API エラー (${res.status})`, detail: await res.text() }, { status: 502 });
  }
  const json = (await res.json()) as { voices: ElevenVoice[] };
  const voices = (json.voices ?? []).map((v) => ({
    voice_id: v.voice_id,
    name: v.name,
    category: v.category ?? "premade",
    preview_url: v.preview_url ?? null,
  }));
  // クローン音声を先頭に
  voices.sort((a, b) => Number(b.category === "cloned") - Number(a.category === "cloned") || a.name.localeCompare(b.name));
  return NextResponse.json({ voices });
}
