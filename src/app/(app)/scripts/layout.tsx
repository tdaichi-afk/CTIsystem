import { requireAdminPage } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** 管理者のみ表示。オペレーターが URL を直接開いてもダッシュボードへ戻す */
export default async function AdminOnlyLayout({ children }: { children: React.ReactNode }) {
  await requireAdminPage();
  return <>{children}</>;
}
