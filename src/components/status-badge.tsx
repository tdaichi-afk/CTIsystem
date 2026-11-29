import { Badge } from "@/components/ui";
import { STATUS_COLORS, STATUS_LABELS, type CustomerStatus } from "@/lib/constants";

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-xs text-slate-400">—</span>;
  const s = status as CustomerStatus;
  return <Badge className={STATUS_COLORS[s] ?? "bg-slate-100"}>{STATUS_LABELS[s] ?? status}</Badge>;
}
