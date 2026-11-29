import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const ALLOWED = new Set(["script-audios", "call-recordings"]);

/** "bucket/path?v=..." 形式の保存値から署名付き再生URLを発行 */
export async function GET(req: Request) {
  const auth = await requireUser();
  if ("response" in auth) return auth.response;
  const ref = new URL(req.url).searchParams.get("ref") || "";
  const clean = ref.split("?")[0];
  const [bucket, ...rest] = clean.split("/");
  if (!ALLOWED.has(bucket) || rest.length === 0) return NextResponse.json({ error: "invalid ref" }, { status: 400 });
  const { data, error } = await getAdminSupabase().storage.from(bucket).createSignedUrl(rest.join("/"), 3600);
  if (error || !data) return NextResponse.json({ error: error?.message ?? "not found" }, { status: 404 });
  return NextResponse.json({ url: data.signedUrl });
}
