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
