export type BackoffInput = {
  attempt: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio?: number;
  random?: () => number;
};

export function computeBackoffDelayMs(input: BackoffInput): number {
  const safeAttempt = Math.max(1, Math.floor(input.attempt));
  const exponential = Math.min(input.maxDelayMs, input.baseDelayMs * 2 ** (safeAttempt - 1));
  const jitterRatio = Math.min(1, Math.max(0, input.jitterRatio ?? 0.25));
  if (jitterRatio === 0) return Math.round(exponential);

  const rand = (input.random ?? Math.random)();
  const offset = (rand * 2 - 1) * jitterRatio;
  return Math.max(100, Math.min(input.maxDelayMs, Math.round(exponential * (1 + offset))));
}

export function sanitizeFailureReason(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : fallback;
  const normalized = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\bat\s+[^\s(]+\s*\([^)]*\)/g, " ")
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s]+/g, "[url]")
    .replace(/[A-Za-z]:\\[^\s]+/g, "[path]")
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, "[path]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]")
    .replace(/\s{2,}/g, " ")
    .trim();
  const safe = normalized.length > 0 ? normalized : fallback;
  return safe.slice(0, 480);
}
