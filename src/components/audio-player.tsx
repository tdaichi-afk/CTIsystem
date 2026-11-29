"use client";
import * as React from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui";

/** Storage の保存値（bucket/path）から署名付きURLを取得して再生 */
export function AudioPlayer({ storageRef, compact }: { storageRef: string | null | undefined; compact?: boolean }) {
  const [url, setUrl] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => setUrl(null), [storageRef]);
  if (!storageRef) return <span className="text-xs text-slate-400">録音なし</span>;
  if (url) return <audio src={url} controls autoPlay className={compact ? "h-8 w-56" : "w-full"} />;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={loading}
      onClick={async () => {
        setLoading(true);
        const res = await fetch(`/api/storage/sign?ref=${encodeURIComponent(storageRef)}`);
        const j = await res.json();
        setLoading(false);
        if (j.url) setUrl(j.url);
      }}
    >
      <Play className="h-3.5 w-3.5" />
      {loading ? "読込中…" : "再生"}
    </Button>
  );
}
