import "server-only";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerSupabase } from "./supabase/server";
import { getAdminSupabase } from "./supabase/admin";
import type { AppUser } from "./types";

export const SESSION_COOKIE = "dialer_session_token";

export type AuthState =
  | { ok: true; user: AppUser }
  | { ok: false; reason: "unauthenticated" | "expired" | "other_session" | "no_profile" };

/** ログインユーザーの users 行を取得し、有効期限・同時ログインを検証する */
export async function getAuthState(): Promise<AuthState> {
  const supabase = await getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, reason: "unauthenticated" };

  const { data: profile } = await getAdminSupabase().from("users").select("*").eq("id", user.id).maybeSingle();
  if (!profile) return { ok: false, reason: "no_profile" };
  const appUser = profile as AppUser;

  if (appUser.expires_at && new Date(appUser.expires_at).getTime() < Date.now()) {
    return { ok: false, reason: "expired" };
  }
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (appUser.active_session_token && token && token !== appUser.active_session_token) {
    return { ok: false, reason: "other_session" };
  }
  return { ok: true, user: appUser };
}

/** Route Handler 用: 未ログインなら 401 レスポンスを返す */
export async function requireUser(opts?: { admin?: boolean }): Promise<{ user: AppUser } | { response: NextResponse }> {
  const state = await getAuthState();
  if (!state.ok) {
    return { response: NextResponse.json({ error: "ログインが必要です", reason: state.reason }, { status: 401 }) };
  }
  if (opts?.admin && state.user.role !== "admin") {
    return { response: NextResponse.json({ error: "管理者権限が必要です" }, { status: 403 }) };
  }
  return { user: state.user };
}

/** 管理者専用ページ（Server Component / layout）用: オペレーターはダッシュボードへ戻す */
export async function requireAdminPage(): Promise<AppUser> {
  const state = await getAuthState();
  if (!state.ok) redirect(`/login?reason=${state.reason}`);
  if (state.user.role !== "admin") redirect("/");
  return state.user;
}
