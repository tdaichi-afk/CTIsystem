"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BarChart3, Users, Workflow, ListChecks, Headphones, FileAudio, Settings, LogOut, Circle, FolderInput, JapaneseYen } from "lucide-react";
import { cn } from "@/lib/utils";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { useTwilio } from "./twilio-provider";

// adminOnly のメニューはオペレーター権限では表示しない（ページ側でも管理者以外はリダイレクト）
const NAV = [
  { href: "/", label: "ダッシュボード", icon: BarChart3 },
  { href: "/customers", label: "顧客管理・再架電", icon: Users },
  { href: "/lists", label: "リスト管理・割り振り", icon: FolderInput, adminOnly: true },
  { href: "/scripts", label: "スクリプト", icon: Workflow, adminOnly: true },
  { href: "/tasks", label: "発信タスク", icon: ListChecks },
  { href: "/operator", label: "オペレーター", icon: Headphones },
  { href: "/records", label: "通話履歴", icon: FileAudio },
  { href: "/usage", label: "利用料金", icon: JapaneseYen },
  { href: "/settings", label: "設定", icon: Settings, adminOnly: true },
];

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, deviceState } = useTwilio();

  async function logout() {
    await fetch("/api/session", { method: "DELETE" });
    await getBrowserSupabase().auth.signOut();
    router.replace("/login");
  }

  return (
    <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r border-slate-200 bg-white">
      <div className="px-5 py-4">
        <div className="text-base font-bold">📞 AI架電システム</div>
        <div className="mt-0.5 text-xs text-slate-500">AIハイブリッド × 人間直接 × CRM</div>
      </div>
      <nav className="flex-1 space-y-0.5 px-2">
        {NAV.filter((n) => !n.adminOnly || user.role === "admin").map((n) => {
          const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
          const Icon = n.icon;
          return (
            <Link
              key={n.href}
              href={n.href}
              className={cn(
                "flex items-center gap-2 rounded-md px-3 py-2 text-sm",
                active ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100",
              )}
            >
              <Icon className="h-4 w-4" />
              {n.label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t px-4 py-3 text-xs">
        <div className="font-medium">{user.name}</div>
        <div className="text-slate-500">{user.role === "admin" ? "管理者" : "オペレーター"}</div>
        <div className="mt-1 flex items-center gap-1 text-slate-500">
          <Circle
            className={cn(
              "h-2.5 w-2.5",
              deviceState === "registered" ? "fill-emerald-500 text-emerald-500" : deviceState === "error" ? "fill-rose-500 text-rose-500" : "fill-amber-400 text-amber-400",
            )}
          />
          ブラウザ通話: {deviceState === "registered" ? "待受中" : deviceState === "error" ? "エラー" : "準備中"}
        </div>
        <button onClick={logout} className="mt-2 flex items-center gap-1 text-slate-500 hover:text-slate-900">
          <LogOut className="h-3.5 w-3.5" />
          ログアウト
        </button>
      </div>
    </aside>
  );
}
