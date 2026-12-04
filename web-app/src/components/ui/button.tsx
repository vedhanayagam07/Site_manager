import * as React from "react";
import { cn } from "@/lib/utils";
import { Loader2 } from "lucide-react";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
  loading?: boolean;
}

const variantClasses: Record<NonNullable<ButtonProps["variant"]>, string> = {
  primary:
    "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white hover:from-[#5B21B6] hover:to-[#6D28D9] active:scale-[0.98] border border-[#5B21B6]/40 shadow-[0_6px_18px_rgba(109,40,217,0.28)] focus-visible:ring-[#6D28D9]",
  secondary:
    "bg-[#6F4E37] text-[#FAF3E8] hover:bg-[#5D4037] active:scale-[0.98] border border-[#5D4037]/40 shadow-[0_4px_14px_rgba(45,27,20,0.18)] focus-visible:ring-[#6F4E37]",
  outline:
    "bg-[rgba(255,252,247,0.72)] text-[#2D1B14] hover:bg-[rgba(255,252,248,0.94)] hover:border-[#6D28D9]/35 active:scale-[0.98] border border-[rgba(111,78,55,0.22)] shadow-xs backdrop-blur-md focus-visible:ring-[#6D28D9]",
  ghost:
    "bg-transparent text-[#5D4037] hover:bg-[#6D28D9]/10 hover:text-[#4C1D95] active:scale-[0.98] border border-transparent focus-visible:ring-[#6D28D9]/30",
  danger:
    "bg-[#DC2626] text-white hover:bg-[#B91C1C] active:scale-[0.98] border border-red-700/30 shadow-[0_6px_16px_rgba(185,28,28,0.22)] focus-visible:ring-[#DC2626]",
};

const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
  sm: "h-8 px-3 text-xs font-medium rounded-lg gap-1.5",
  md: "h-10 px-4 text-sm font-medium rounded-xl gap-2",
  lg: "h-11 px-5 text-sm font-semibold rounded-xl gap-2",
  icon: "h-9 w-9 p-0 rounded-xl",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "md",
      loading = false,
      disabled,
      children,
      type = "button",
      ...props
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={cn(
          "inline-flex items-center justify-center whitespace-nowrap transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-[#FAF3E8] disabled:pointer-events-none disabled:opacity-40 cursor-pointer font-medium",
          variantClasses[variant],
          sizeClasses[size],
          className
        )}
        {...props}
      >
        {loading && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";
