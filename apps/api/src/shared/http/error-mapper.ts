import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiErrorCode } from "@cardapio/contracts";
import { DomainError } from "../errors/domain-error.js";
import type { Logger } from "../logging/logger.js";
import type { AppEnvironment } from "./app-environment.js";

export type ErrorStatusMap = Partial<Record<ApiErrorCode, ContentfulStatusCode>>;

export function mergeErrorStatusMaps(...maps: readonly ErrorStatusMap[]): ErrorStatusMap {
  const merged: ErrorStatusMap = {};
  for (const map of maps) {
    for (const [rawCode, status] of Object.entries(map)) {
      if (status === undefined) continue;
      const code = rawCode as ApiErrorCode;
      const existing = merged[code];
      if (existing !== undefined && existing !== status) {
        throw new Error(`Conflicting HTTP status mapping for domain error code "${code}"`);
      }
      merged[code] = status;
    }
  }
  return merged;
}

export function createApiErrorHandler(statusByCode: ErrorStatusMap, logger: Logger) {
  return (error: Error, c: Context<AppEnvironment>) => {
    if (error instanceof DomainError) {
      const status = statusByCode[error.code];
      if (status !== undefined) {
        return c.json(
          error.details ? { error: error.code, ...error.details } : { error: error.code },
          status,
        );
      }
    }
    logger.error("api.request_failed", { errorType: error.name });
    return c.json({ error: "internal_error" }, 500);
  };
}
