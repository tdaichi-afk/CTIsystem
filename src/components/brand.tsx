import { cn } from "@/lib/utils";

/** CallSync のロゴマーク（src/app/icon.svg と同じ図柄） */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={cn("h-8 w-8 shrink-0", className)} aria-hidden="true">
      <defs>
        <linearGradient id="callsync-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fb923c" />
          <stop offset="1" stopColor="#ea580c" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" fill="url(#callsync-g)" />
      <g fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 20a9 9 0 0 1 15.4-6.4" />
        <path d="M27.5 9.5v4.6h-4.6" />
        <path d="M29 20a9 9 0 0 1-15.4 6.4" />
        <path d="M12.5 30.5v-4.6h4.6" />
      </g>
      <circle cx="20" cy="20" r="3.2" fill="#fff" />
    </svg>
  );
}

/** ロゴマーク + 「CallSync」 */
export function Brand({ className, sub }: { className?: string; sub?: string }) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <BrandMark />
      <div className="min-w-0">
        <div className="text-base font-bold leading-tight tracking-tight">CallSync</div>
        {sub && <div className="truncate text-[11px] leading-tight opacity-70">{sub}</div>}
      </div>
    </div>
  );
}
