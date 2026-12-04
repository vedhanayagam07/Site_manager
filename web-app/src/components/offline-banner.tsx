"use client";

import React from "react";
import { WifiOff, RefreshCw } from "lucide-react";
import { useOfflineSync } from "@/hooks/use-offline-sync";

export function OfflineBanner() {
  const { isOnline, pendingCount, isSyncing, triggerSync } = useOfflineSync();

  if (isOnline && pendingCount === 0) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`border-b px-4 py-2 text-xs transition-colors backdrop-blur-xl ${
        !isOnline
          ? "border-[#B45309]/25 bg-amber-500/12 text-[#92400E]"
          : "border-[#6D28D9]/25 bg-[#6D28D9]/10 text-[#4C1D95]"
      }`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {!isOnline ? (
            <WifiOff className="h-4 w-4 shrink-0 text-[#B45309]" />
          ) : (
            <RefreshCw
              className={`h-4 w-4 shrink-0 text-[#6D28D9] ${isSyncing ? "animate-spin" : ""}`}
            />
          )}
          <span>
            {!isOnline ? (
              <>
                <strong className="text-[#2D1B14]">Working Offline:</strong> Network connection lost. Submissions will be stored in your local Outbox.
              </>
            ) : (
              <>
                <strong className="text-[#2D1B14]">Online:</strong> {pendingCount} submission{pendingCount === 1 ? "" : "s"} pending synchronization.
              </>
            )}
          </span>
        </div>

        {pendingCount > 0 && isOnline && (
          <button
            type="button"
            onClick={triggerSync}
            disabled={isSyncing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#6D28D9]/30 bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] px-2.5 py-1 text-xs font-semibold text-white shadow-xs hover:from-[#5B21B6] hover:to-[#6D28D9] disabled:opacity-50 cursor-pointer transition-colors"
          >
            <RefreshCw className={`h-3 w-3 ${isSyncing ? "animate-spin" : ""}`} />
            {isSyncing ? "Syncing…" : `Sync Outbox (${pendingCount})`}
          </button>
        )}
      </div>
    </div>
  );
}
