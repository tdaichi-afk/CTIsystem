import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { syncToCallNexus } from "@/lib/callnexus";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** 管理者の「今すぐ送信」: 21時を待たずに未送信の架電結果を CallNexus へ送る */
export async function POST() {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  try {
    return NextResponse.json(await syncToCallNexus(getAdminSupabase(), "manual"));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
