"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BarChart3, Users, Workflow, ListChecks, Headphones, FileAudio, Settings, LogOut, Circle, FolderInput, JapaneseYen } from "lucide-react";
import { cn } from "@/lib/utils";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { useTwilio } from "./twilio-provider";
import { Brand } from "./brand";

// adminOnly のメニューはオペレーター権限では表示しない（ページ側でも管理者以外はリダイレクト）
const NAV = [
  { href: "/", label: "ダッシュボード", icon: BarChart3 },
  { href: "/customers", label: "顧客管理・再架電", icon: Users },
  { href: "/lists", label: "リスト管理・割り振り", icon: FolderInput, adminOnly: true },
  { href: "/scripts", label: "スクリプト", icon: Workflow, adminOnly: true },
  { href: "/tasks", label: "発信タスク", icon: ListChecks },
  { href: "/operator", label: "通話", icon: Headphones },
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
    <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="border-b border-white/10 px-4 py-4">
        <Brand className="text-white" sub="AIハイブリッド × 人間直接 × CRM" />
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
        {NAV.filter((n) => !n.adminOnly || user.role === "admin").map((n) => {
          const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
          const Icon = n.icon;
          return (
            <Link
              key={n.href}
              href={n.href}
              className={cn(
                "flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors",
                active ? "bg-sidebar-accent font-semibold text-white" : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-white",
              )}
            >
              <Icon className={cn("h-4 w-4", active && "text-brand-light")} />
              {n.label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-white/10 px-4 py-3 text-xs">
        <div className="font-medium text-white">{user.name}</div>
        <div className="text-sidebar-foreground/70">{user.role === "admin" ? "管理者" : "オペレーター"}</div>
        <div className="mt-1 flex items-center gap-1 text-sidebar-foreground/70">
          <Circle
            className={cn(
              "h-2.5 w-2.5",
              deviceState === "registered" ? "fill-emerald-500 text-emerald-500" : deviceState === "error" ? "fill-rose-500 text-rose-500" : "fill-amber-400 text-amber-400",
            )}
          />
          ブラウザ通話: {deviceState === "registered" ? "待受中" : deviceState === "error" ? "エラー" : "準備中"}
        </div>
        <button onClick={logout} className="mt-2 flex items-center gap-1 text-sidebar-foreground/70 hover:text-white">
          <LogOut className="h-3.5 w-3.5" />
          ログアウト
        </button>
      </div>
    </aside>
  );
}
