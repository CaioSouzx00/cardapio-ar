import type { Context, MiddlewareHandler } from "hono";
import type { HttpBindings } from "@hono/node-server";
import type { AuthenticatedSession } from "../domain/auth.js";
import { CaptureDomainError } from "../domain/capture.js";
import { DishConflictError } from "../domain/dish.js";
import { ModelPublicationDomainError } from "../domain/model-publication.js";

export type AppEnvironment = {
  Bindings: HttpBindings;
  Variables: { session: AuthenticatedSession };
};

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_KEYS = 10_000;
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const CAPTURE_ERROR_STATUS = {
  dish_not_found: 404,
  capture_not_found: 404,
  capture_locked: 409,
  capture_not_submitted: 409,
  processing_in_progress: 409,
  slot_limit_exceeded: 409,
  capture_incomplete: 422,
  insufficient_resolution: 422,
  invalid_image: 400,
  slot_mismatch: 400,
  photo_too_large: 413,
} as const satisfies Record<CaptureDomainError["code"], number>;

const MODEL_PUBLICATION_ERROR_STATUS = {
  dish_or_model_not_found: 404,
  model_not_validated: 422,
  processing_in_progress: 409,
} as const satisfies Record<ModelPublicationDomainError["code"], number>;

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

export function mapApiErrorToResponse(error: Error, c: Context<AppEnvironment>) {
  if (error instanceof DishConflictError) {
    return c.json({ error: "dish_conflict" }, 409);
  }
  if (error instanceof ModelPublicationDomainError) {
    return c.json({ error: error.code }, MODEL_PUBLICATION_ERROR_STATUS[error.code]);
  }
  if (error instanceof CaptureDomainError) {
    return c.json(
      error.validation
        ? { error: error.code, validation: error.validation }
        : { error: error.code },
      CAPTURE_ERROR_STATUS[error.code],
    );
  }
  console.error(JSON.stringify({ event: "api.request_failed", errorType: error.name }));
  return c.json({ error: "internal_error" }, 500);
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

export async function parseJsonSafely(raw: string): Promise<unknown> {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
