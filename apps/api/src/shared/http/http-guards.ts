import type { MiddlewareHandler } from "hono";
import type { AppEnvironment } from "./app-environment.js";

export type { AppEnvironment };

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_KEYS = 10_000;
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function requireSameOriginNoStore(
  publicAppOrigin: string,
): MiddlewareHandler<AppEnvironment> {
  return async (c, next) => {
    if (MUTATION_METHODS.has(c.req.method) && c.req.header("Origin") !== publicAppOrigin) {
      c.header("Cache-Control", "no-store");
      return c.json({ error: "forbidden_origin" }, 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
  };
}

export function createLoginRateLimiter() {
  const failures = new Map<string, { count: number; resetAt: number }>();

  function pruneExpired(now: number): void {
    for (const [candidate, entry] of failures) {
      if (entry.resetAt <= now) failures.delete(candidate);
    }
  }

  return {
    isLimited(key: string, maxFailures: number, now: number): boolean {
      pruneExpired(now);
      const current = failures.get(key);
      if (!current && failures.size >= RATE_MAX_KEYS) return true;
      return Boolean(current && current.count >= maxFailures);
    },
    recordFailure(key: string, now: number): void {
      pruneExpired(now);
      const current = failures.get(key);
      if (!current && failures.size >= RATE_MAX_KEYS) return;
      if (!current || current.resetAt <= now) {
        failures.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
      } else {
        current.count += 1;
      }
    },
    clear(key: string): void {
      failures.delete(key);
    },
  };
}

export function createFixedWindowRateLimiter(options: { windowMs: number; maxKeys?: number }) {
  const maxKeys = options.maxKeys ?? RATE_MAX_KEYS;
  const hits = new Map<string, { count: number; resetAt: number }>();

  function pruneExpired(now: number): void {
    for (const [candidate, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(candidate);
    }
  }

  return {
    consume(key: string, maxRequests: number, now: number): boolean {
      pruneExpired(now);
      const current = hits.get(key);
      if (!current || current.resetAt <= now) {
        if (!current && hits.size >= maxKeys) return false;
        hits.set(key, { count: 1, resetAt: now + options.windowMs });
        return true;
      }
      if (current.count >= maxRequests) return false;
      current.count += 1;
      return true;
    },
  };
}

export async function parseJsonSafely(raw: string): Promise<unknown> {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
