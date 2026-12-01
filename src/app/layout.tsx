import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CallSync",
  description: "CallSync｜AIハイブリッド＆人間直接の架電システム（CRM・再架電機能付き）",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body className="antialiased">{children}</body>
    </html>
  );
}
