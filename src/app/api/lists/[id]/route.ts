import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** リスト削除（管理者）。作成済みの発信タスクと通話履歴は残る */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser({ admin: true });
  if ("response" in auth) return auth.response;
  const { id } = await ctx.params;
  const { error } = await getAdminSupabase().from("call_lists").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
