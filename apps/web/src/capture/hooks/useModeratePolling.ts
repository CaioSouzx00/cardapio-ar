import React from "react";

const DEFAULT_BASE_INTERVAL_MS = 3_000;
const DEFAULT_MAX_INTERVAL_MS = 15_000;
const BACKOFF_MULTIPLIERS = [1, 1.67, 2.67, 4, 5] as const;

export function computePollDelayMs(
  unchangedCount: number,
  baseIntervalMs = DEFAULT_BASE_INTERVAL_MS,
  maxIntervalMs = DEFAULT_MAX_INTERVAL_MS,
): number {
  const safeBase = Math.max(10, baseIntervalMs);
  const safeMax = Math.max(safeBase, maxIntervalMs);
  const idx = Math.min(Math.max(0, unchangedCount), BACKOFF_MULTIPLIERS.length - 1);
  const multiplier = BACKOFF_MULTIPLIERS[idx]!;
  return Math.min(safeMax, Math.round(safeBase * multiplier));
}

type UseModeratePollingOptions = {
  enabled: boolean;
  signature: string;
  onPoll: () => Promise<void>;
  baseIntervalMs?: number;
  maxIntervalMs?: number;
};

/**
 * Sequential polling hook with progressive backoff and automatic pause when the tab is hidden.
 * Never overlaps concurrent requests and resets backoff whenever observed job state changes.
 */
export function useModeratePolling({
  enabled,
  signature,
  onPoll,
  baseIntervalMs = DEFAULT_BASE_INTERVAL_MS,
  maxIntervalMs = DEFAULT_MAX_INTERVAL_MS,
}: UseModeratePollingOptions): void {
  const onPollRef = React.useRef(onPoll);
  onPollRef.current = onPoll;

  const signatureRef = React.useRef(signature);
  const unchangedCountRef = React.useRef(0);
  const inFlightRef = React.useRef(false);

  React.useEffect(() => {
    if (signatureRef.current !== signature) {
      signatureRef.current = signature;
      unchangedCountRef.current = 0;
    }
  }, [signature]);

  React.useEffect(() => {
    if (!enabled) {
      unchangedCountRef.current = 0;
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const clearScheduled = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearScheduled();
      if (cancelled || document.visibilityState === "hidden") return;
      const delay = computePollDelayMs(unchangedCountRef.current, baseIntervalMs, maxIntervalMs);
      timerId = window.setTimeout(() => {
        void runCycle();
      }, delay);
    };

    const runCycle = async () => {
      if (cancelled || inFlightRef.current || document.visibilityState === "hidden") return;
      const prevSignature = signatureRef.current;
      inFlightRef.current = true;
      try {
        await onPollRef.current();
      } finally {
        inFlightRef.current = false;
      }
      if (cancelled) return;
      if (signatureRef.current === prevSignature) {
        unchangedCountRef.current = Math.min(
          unchangedCountRef.current + 1,
          BACKOFF_MULTIPLIERS.length - 1,
        );
      } else {
        unchangedCountRef.current = 0;
      }
      scheduleNext();
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        clearScheduled();
        return;
      }
      unchangedCountRef.current = 0;
      clearScheduled();
      void runCycle();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      clearScheduled();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, baseIntervalMs, maxIntervalMs]);
}
