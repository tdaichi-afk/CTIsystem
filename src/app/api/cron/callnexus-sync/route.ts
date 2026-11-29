import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { syncToCallNexus } from "@/lib/callnexus";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Vercel Cron（毎日21時 JST = 12:00 UTC。vercel.json）: 未送信の架電結果を CallNexus へ送る */
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await syncToCallNexus(getAdminSupabase(), "cron"));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
