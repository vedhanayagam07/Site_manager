"use client";

import React, { useEffect } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  maxWidthClass = "max-w-lg",
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2D1B14]/45 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          "flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-[rgba(111,78,55,0.22)] bg-[linear-gradient(155deg,rgba(255,252,247,0.96),rgba(247,237,223,0.92))] shadow-[0_28px_72px_rgba(45,27,20,0.26),inset_0_1px_0_rgba(255,255,255,0.95)] backdrop-blur-2xl animate-in fade-in-0 zoom-in-95 duration-150",
          maxWidthClass
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[rgba(111,78,55,0.14)] px-5 py-4">
          <div>
            <h2 id="modal-title" className="text-base font-semibold tracking-tight text-[#2D1B14]">
              {title}
            </h2>
            {description && (
              <p className="mt-0.5 text-xs text-[#5D4037]">{description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-[#8C6D5A] transition-colors hover:bg-[#6D28D9]/10 hover:text-[#5B21B6] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5 text-[#2D1B14]">{children}</div>
      </div>
    </div>
  );
}
