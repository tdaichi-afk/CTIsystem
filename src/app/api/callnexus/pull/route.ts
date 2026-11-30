import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { pullFromCallNexus } from "@/lib/callnexus-pull";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** 「CallNexus反映」ボタン（管理者のみ）: CallNexus のメンバー名・リストを取り込んで最新にする */
export async function POST() {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  try {
    return NextResponse.json(await pullFromCallNexus(getAdminSupabase()));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
