import { cn } from "@/lib/utils";
import type { CheckStatus } from "@/types/database";

export function StatusBadge({
  status,
  size = "md",
}: {
  status: CheckStatus | null;
  size?: "sm" | "md";
}) {
  const label = status ?? "UNKNOWN";
  const color =
    status === "UP"
      ? "bg-up/10 text-up border-up/30"
      : status === "DOWN"
        ? "bg-down/10 text-down border-down/30"
        : "bg-gray-500/10 text-gray-500 border-gray-500/30";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border font-medium",
        size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs",
        color
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          status === "UP" ? "bg-up" : status === "DOWN" ? "bg-down" : "bg-gray-400"
        )}
      />
      {label}
    </span>
  );
}
