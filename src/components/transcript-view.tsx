import { cn } from "@/lib/utils";
import type { TranscriptEntry } from "@/lib/types";

const ROLE = {
  ai: { label: "AI", cls: "bg-indigo-50 text-indigo-900" },
  customer: { label: "顧客", cls: "bg-white border border-slate-200" },
  operator: { label: "オペ", cls: "bg-emerald-50 text-emerald-900" },
  system: { label: "システム", cls: "bg-transparent text-slate-400 text-xs" },
} as const;

export function TranscriptView({
  entries,
  interim,
  className,
}: {
  entries: TranscriptEntry[];
  interim?: { role: string; text: string } | null;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5 text-sm", className)}>
      {entries.length === 0 && !interim && <div className="text-xs text-slate-400">文字起こしはまだありません</div>}
      {entries.map((e, i) => {
        const r = ROLE[e.role] ?? ROLE.system;
        return (
          <div key={i} className={cn("rounded-md px-2.5 py-1.5", r.cls)}>
            <span className="mr-2 text-[10px] font-semibold uppercase text-slate-500">{r.label}</span>
            {e.text}
          </div>
        );
      })}
      {interim?.text && (
        <div className="rounded-md border border-dashed border-slate-300 px-2.5 py-1.5 text-slate-500">
          <span className="mr-2 text-[10px] font-semibold text-slate-400">{interim.role === "operator" ? "オペ" : "顧客"}（認識中）</span>
          {interim.text}
        </div>
      )}
    </div>
  );
}
