import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/** ログインユーザーの権限で動く Supabase クライアント（Server Component / Route Handler 用） */
export async function getServerSupabase() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Server Component から呼ばれた場合は middleware 側で更新されるため無視
          }
        },
      },
    },
  );
}
