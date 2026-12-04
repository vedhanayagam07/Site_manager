import React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface StatCardProps {
  label: string;
  value: string | number;
  subtitle?: string;
  icon: LucideIcon;
  tone?: "blue" | "slate" | "emerald" | "amber" | "red";
  onClick?: () => void;
}

const toneIconStyles: Record<NonNullable<StatCardProps["tone"]>, string> = {
  blue: "bg-[#6D28D9]/12 text-[#6D28D9] border border-[#6D28D9]/25 shadow-[0_4px_12px_rgba(109,40,217,0.14)]",
  slate: "bg-[#6F4E37]/12 text-[#5D4037] border border-[#6F4E37]/25",
  emerald: "bg-emerald-600/12 text-[#047857] border border-emerald-600/25 shadow-[0_4px_12px_rgba(4,120,87,0.12)]",
  amber: "bg-amber-600/12 text-[#B45309] border border-amber-600/25 shadow-[0_4px_12px_rgba(180,83,9,0.12)]",
  red: "bg-red-600/12 text-[#B91C1C] border border-red-600/25 shadow-[0_4px_12px_rgba(185,28,28,0.12)]",
};

export function StatCard({
  label,
  value,
  subtitle,
  icon: Icon,
  tone = "blue",
  onClick,
}: StatCardProps) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full items-start justify-between rounded-2xl border border-[rgba(111,78,55,0.17)] bg-[linear-gradient(145deg,rgba(255,253,249,0.86),rgba(247,236,220,0.72))] backdrop-blur-xl p-5 text-left shadow-[0_12px_32px_-8px_rgba(59,35,22,0.12),inset_0_1px_0_rgba(255,255,255,0.92)] transition-all duration-200",
        onClick && "cursor-pointer hover:border-[#6D28D9]/40 hover:bg-[linear-gradient(145deg,rgba(255,254,251,0.95),rgba(246,232,255,0.75))] hover:shadow-[0_16px_38px_-6px_rgba(91,33,182,0.16)] active:scale-[0.99]"
      )}
    >
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wider text-[#6F4E37]">
          {label}
        </p>
        <p className="mt-2 text-2xl font-bold tracking-tight text-[#2D1B14]">
          {value}
        </p>
        {subtitle && (
          <p className="mt-1 truncate text-xs text-[#8C6D5A]">{subtitle}</p>
        )}
      </div>
      <div className={cn("rounded-xl p-2.5 shrink-0", toneIconStyles[tone])}>
        <Icon className="h-5 w-5" />
      </div>
    </Tag>
  );
}
