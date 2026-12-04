import * as React from "react";
import { cn } from "@/lib/utils";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, error, hint, id, ...props }, ref) => {
    const generatedId = React.useId();
    const inputId = id ?? generatedId;
    return (
      <div className="space-y-1.5">
        {label && (
          <label
            htmlFor={inputId}
            className="block text-xs font-medium text-[#5D4037]"
          >
            {label}
          </label>
        )}
        <input
          id={inputId}
          ref={ref}
          className={cn(
            "flex h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.76)] backdrop-blur-sm px-3 py-2 text-sm text-[#2D1B14] placeholder:text-[#8C6D5A] transition-colors focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20 disabled:cursor-not-allowed disabled:opacity-50",
            error && "border-[#B91C1C] focus:border-[#B91C1C] focus:ring-[#B91C1C]/20",
            className
          )}
          {...props}
        />
        {error ? (
          <p className="text-xs text-[#B91C1C]">{error}</p>
        ) : hint ? (
          <p className="text-xs text-[#8C6D5A]">{hint}</p>
        ) : null}
      </div>
    );
  }
);
Input.displayName = "Input";

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, label, error, id, children, ...props }, ref) => {
    const generatedId = React.useId();
    const selectId = id ?? generatedId;
    return (
      <div className="space-y-1.5">
        {label && (
          <label
            htmlFor={selectId}
            className="block text-xs font-medium text-[#5D4037]"
          >
            {label}
          </label>
        )}
        <select
          id={selectId}
          ref={ref}
          className={cn(
            "flex h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.76)] backdrop-blur-sm px-3 py-2 text-sm text-[#2D1B14] transition-colors focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none focus:ring-2 focus:ring-[#6D28D9]/20 disabled:cursor-not-allowed disabled:opacity-50",
            error && "border-[#B91C1C] focus:border-[#B91C1C] focus:ring-[#B91C1C]/20",
            className
          )}
          {...props}
        >
          {children}
        </select>
        {error && <p className="text-xs text-[#B91C1C]">{error}</p>}
      </div>
    );
  }
);
Select.displayName = "Select";
