import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** チェックイン／チェックアウト（ページ離脱時は sendBeacon で自動チェックアウト） */
export async function POST(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  let checkedIn = false;
  try {
    const body = JSON.parse((await req.text()) || "{}");
    checkedIn = !!body.checkedIn;
  } catch {}
  const update = checkedIn
    ? { is_checked_in: true, status: auth.user.status === "talking" ? "talking" : "idle" }
    : { is_checked_in: false, status: "offline" };
  const { error } = await getAdminSupabase().from("users").update(update).eq("id", auth.user.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, ...update });
}
