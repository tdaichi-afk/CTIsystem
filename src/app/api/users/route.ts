import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** オペレーターアカウント追加（管理者のみ） */
export async function POST(req: Request) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const b = (await req.json()) as {
    email?: string;
    password?: string;
    name?: string;
    role?: "admin" | "operator";
    maxChannels?: number;
    expiresAt?: string | null;
  };
  if (!b.email || !b.password || b.password.length < 8) {
    return NextResponse.json({ error: "メールアドレスと8文字以上のパスワードは必須です" }, { status: 400 });
  }
  const db = getAdminSupabase();
  const { data, error } = await db.auth.admin.createUser({
    email: b.email,
    password: b.password,
    email_confirm: true,
    user_metadata: {
      name: b.name || b.email.split("@")[0],
      role: b.role ?? "operator",
      max_channels: b.maxChannels ?? 3,
      expires_at: b.expiresAt ?? "",
    },
  });
  if (error || !data.user) return NextResponse.json({ error: error?.message ?? "作成に失敗しました" }, { status: 400 });
  return NextResponse.json({ id: data.user.id });
}

/** アカウント削除（管理者のみ） */
export async function DELETE(req: Request) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id は必須です" }, { status: 400 });
  if (id === auth.user.id) return NextResponse.json({ error: "自分自身は削除できません" }, { status: 400 });
  const { error } = await getAdminSupabase().auth.admin.deleteUser(id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
