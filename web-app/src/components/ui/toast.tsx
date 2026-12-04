"use client";

import React, { createContext, useCallback, useContext, useState } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

type ToastType = "success" | "error" | "info" | "warning";

interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
}

interface ToastContextValue {
  toast: (message: string, type?: ToastType) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
  warning: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (message: string, type: ToastType = "info") => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setItems((prev) => [...prev, { id, type, message }]);
      window.setTimeout(() => dismiss(id), 4500);
    },
    [dismiss]
  );

  const value: ToastContextValue = {
    toast: push,
    success: (m) => push(m, "success"),
    error: (m) => push(m, "error"),
    info: (m) => push(m, "info"),
    warning: (m) => push(m, "warning"),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-20 z-50 flex w-full max-w-sm flex-col gap-2.5 sm:bottom-5">
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={cn(
              "pointer-events-auto flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm shadow-[0_14px_40px_rgba(45,27,20,0.18)] backdrop-blur-2xl animate-in slide-in-from-right-4 duration-150",
              item.type === "success" && "border-emerald-600/25 bg-[rgba(255,252,247,0.94)] text-[#2D1B14]",
              item.type === "error" && "border-red-600/25 bg-[rgba(255,252,247,0.94)] text-[#2D1B14]",
              item.type === "warning" && "border-amber-600/28 bg-[rgba(255,252,247,0.94)] text-[#2D1B14]",
              item.type === "info" && "border-[#6D28D9]/25 bg-[rgba(255,252,247,0.94)] text-[#2D1B14]"
            )}
          >
            {item.type === "success" && (
              <div className="rounded-lg bg-emerald-500/15 p-1 text-[#047857] shrink-0">
                <CheckCircle2 className="h-4 w-4" />
              </div>
            )}
            {item.type === "error" && (
              <div className="rounded-lg bg-red-500/15 p-1 text-[#B91C1C] shrink-0">
                <AlertCircle className="h-4 w-4" />
              </div>
            )}
            {item.type === "warning" && (
              <div className="rounded-lg bg-amber-500/15 p-1 text-[#B45309] shrink-0">
                <AlertCircle className="h-4 w-4" />
              </div>
            )}
            {item.type === "info" && (
              <div className="rounded-lg bg-[#6D28D9]/15 p-1 text-[#6D28D9] shrink-0">
                <Info className="h-4 w-4" />
              </div>
            )}
            <span className="flex-1 text-xs font-medium leading-5 text-[#2D1B14]">{item.message}</span>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="rounded-lg p-1 text-[#8C6D5A] hover:bg-[#6D28D9]/10 hover:text-[#5B21B6] cursor-pointer transition-colors"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}
