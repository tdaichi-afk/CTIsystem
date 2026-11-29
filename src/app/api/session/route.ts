import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { getServerSupabase } from "@/lib/supabase/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { SESSION_COOKIE } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** ログイン直後に呼び出し、同時ログイン防止用のセッショントークンを発行する */
export async function POST() {
  const supabase = await getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const db = getAdminSupabase();
  const { data: profile } = await db.from("users").select("expires_at").eq("id", user.id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "ユーザー情報が見つかりません" }, { status: 403 });
  if (profile.expires_at && new Date(profile.expires_at).getTime() < Date.now()) {
    return NextResponse.json({ error: "アカウントの有効期限が切れています。管理者に延長を依頼してください。" }, { status: 403 });
  }
  const token = randomBytes(24).toString("hex");
  await db.from("users").update({ active_session_token: token }).eq("id", user.id);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
  return res;
}

/** ログアウト時: チェックアウトしてトークンを破棄 */
export async function DELETE() {
  const supabase = await getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    await getAdminSupabase()
      .from("users")
      .update({ active_session_token: null, is_checked_in: false, status: "offline" })
      .eq("id", user.id);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
