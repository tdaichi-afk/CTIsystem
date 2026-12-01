"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { Button, Card, Field, Input } from "@/components/ui";
import { Brand } from "@/components/brand";

const REASONS: Record<string, string> = {
  expired: "アカウントの有効期限が切れています。管理者に延長を依頼してください。",
  other_session: "別の端末でログインされたため、ログアウトしました。",
  no_profile: "ユーザー情報が見つかりません。管理者に問い合わせてください。",
};

function LoginForm() {
  const router = useRouter();
  const sp = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(REASONS[sp.get("reason") ?? ""] ?? null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = getBrowserSupabase();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setError("メールアドレスまたはパスワードが違います");
      setLoading(false);
      return;
    }
    const res = await fetch("/api/session", { method: "POST" });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      await supabase.auth.signOut();
      setError(j.error ?? "ログインできませんでした");
      setLoading(false);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <Card className="relative w-full max-w-sm p-6 shadow-xl">
      <Brand className="mb-4" />
      <p className="mb-5 text-sm text-slate-500">ログインしてください</p>
      <form onSubmit={submit} className="space-y-4">
        <Field label="メールアドレス">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </Field>
        <Field label="パスワード">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        </Field>
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <Button className="w-full" disabled={loading}>
          {loading ? "ログイン中…" : "ログイン"}
        </Button>
      </form>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-sidebar p-4">
      <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand-light/25 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-orange-500/10 blur-3xl" />
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
