import * as React from "react";
import { cn } from "@/lib/utils";

export type BadgeVariant =
  | "neutral"
  | "blue"
  | "success"
  | "warning"
  | "danger"
  | "navy";

const variantStyles: Record<BadgeVariant, string> = {
  neutral: "bg-[#6F4E37]/10 text-[#5D4037] border-[#6F4E37]/22",
  blue: "bg-[#6D28D9]/12 text-[#5B21B6] border-[#6D28D9]/25",
  success: "bg-emerald-600/12 text-[#047857] border-emerald-600/25",
  warning: "bg-amber-600/12 text-[#92400E] border-amber-600/28",
  danger: "bg-red-600/12 text-[#B91C1C] border-red-600/25",
  navy: "bg-[#2D1B14] text-[#FAF3E8] border-[#6F4E37]/30",
};

export function Badge({
  children,
  variant = "neutral",
  className,
}: {
  children: React.ReactNode;
  variant?: BadgeVariant;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-xs font-medium leading-4 whitespace-nowrap shadow-xs",
        variantStyles[variant],
        className
      )}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const value = (status ?? "Unknown").trim();
  const lower = value.toLowerCase();

  let variant: BadgeVariant = "neutral";
  if (["active", "present", "completed", "received", "ok"].includes(lower)) {
    variant = "success";
  } else if (["on hold", "half day", "low stock", "warning"].includes(lower)) {
    variant = "warning";
  } else if (["disabled", "inactive", "absent", "used", "danger"].includes(lower)) {
    variant = lower === "used" ? "blue" : "danger";
  } else if (["admin", "projectmanager"].includes(lower)) {
    variant = "blue";
  }

  return <Badge variant={variant}>{value}</Badge>;
}
