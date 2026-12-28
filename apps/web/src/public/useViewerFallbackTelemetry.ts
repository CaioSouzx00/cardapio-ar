import React from "react";
import type { ViewerFallbackCategory } from "@cardapio/contracts";
import { reportPublicMenuEvent, reportViewerFallback } from "./public-menu-client";

const MAX_PENDING_OFFLINE_EVENTS = 10;
type PendingFallback = ReturnType<typeof reportViewerFallback>;

export function useViewerFallbackTelemetry(token: string) {
  const reportedKeysRef = React.useRef<Set<string>>(new Set());
  const pendingOfflineRef = React.useRef<PendingFallback[]>([]);

  React.useEffect(() => {
    reportedKeysRef.current.clear();
    pendingOfflineRef.current = [];
  }, [token]);

  React.useEffect(() => {
    function flushPending(): void {
      if (pendingOfflineRef.current.length === 0) return;
      const queued = [...pendingOfflineRef.current];
      pendingOfflineRef.current = [];
      for (const event of queued) {
        void reportPublicMenuEvent(token, event).catch(() => {
          // Best-effort telemetry: drop silently if retry still fails.
        });
      }
    }

    window.addEventListener("online", flushPending);
    return () => window.removeEventListener("online", flushPending);
  }, [token]);

  return React.useCallback(
    (scopeKey: string, category: ViewerFallbackCategory, dishId?: string) => {
      const dedupeKey = `${scopeKey}:${category}`;
      if (reportedKeysRef.current.has(dedupeKey)) return;
      reportedKeysRef.current.add(dedupeKey);
      const event = reportViewerFallback(token, category, dishId);

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        if (pendingOfflineRef.current.length < MAX_PENDING_OFFLINE_EVENTS) {
          pendingOfflineRef.current.push(event);
        }
        return;
      }

      void reportPublicMenuEvent(token, event).catch(() => {
        if (
          typeof navigator !== "undefined" &&
          navigator.onLine === false &&
          pendingOfflineRef.current.length < MAX_PENDING_OFFLINE_EVENTS
        ) {
          pendingOfflineRef.current.push(event);
        }
      });
    },
    [token],
  );
}
