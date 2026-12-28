import { createHash } from "node:crypto";
import { Hono } from "hono";
import {
  publicMenuAnalyticsEventInputSchema,
  publicMenuAnalyticsExportQuerySchema,
} from "@cardapio/contracts";
import { createFixedWindowRateLimiter, parseJsonSafely } from "../../../shared/http/http-guards.js";
import type { Context } from "hono";
import type { AppEnvironment } from "../../../shared/http/app-environment.js";
import type { MiddlewareHandler } from "hono";
import type { PublicMenuAnalyticsContextResolver } from "../domain/public-menu-analytics.js";
import { PublicMenuAnalyticsUseCases } from "../application/public-menu-analytics.js";

const MAX_EVENT_BODY_BYTES = 512;
const MAX_EVENTS_PER_TOKEN_PER_MINUTE = 120;

async function readEventBody(c: Context<AppEnvironment>): Promise<string | null> {
  const declaredLength = Number(c.req.header("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_EVENT_BODY_BYTES) return null;
  const reader = c.req.raw.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let byteLength = 0;
  let body = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteLength += chunk.value.byteLength;
      if (byteLength > MAX_EVENT_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function createPublicMenuAnalyticsRoutes(
  analytics: PublicMenuAnalyticsUseCases,
  resolveContext: PublicMenuAnalyticsContextResolver,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  const limiter = createFixedWindowRateLimiter({ windowMs: 60_000 });
  return new Hono<AppEnvironment>()
    .post("/public/tables/:token/events", async (c) => {
      c.header("Cache-Control", "no-store");
      const rawText = await readEventBody(c);
      if (rawText === null) return c.json({ error: "invalid_request" }, 400);
      const parsed = publicMenuAnalyticsEventInputSchema.safeParse(await parseJsonSafely(rawText));
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

      const token = c.req.param("token");
      const rateLimitKey = createHash("sha256").update(token).digest("hex");
      if (!limiter.consume(`token:${rateLimitKey}`, MAX_EVENTS_PER_TOKEN_PER_MINUTE, Date.now())) {
        return c.json({ error: "try_again_later" }, 429, { "Retry-After": "60" });
      }
      const resolved = await resolveContext(token);
      if (!resolved) return c.json({ error: "menu_unavailable" }, 404);
      if (parsed.data.dishId && !resolved.dishIds.includes(parsed.data.dishId)) {
        return c.json({ error: "invalid_request" }, 400);
      }

      const inserted = await analytics.record(resolved, parsed.data);
      return c.body(null, inserted ? 201 : 204);
    })
    .get("/admin/analytics/public-menu.csv", requireSession, async (c) => {
      const parsed = publicMenuAnalyticsExportQuerySchema.safeParse(c.req.query());
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

      const csv = await analytics.exportCsv(c.get("session").restaurantId, parsed.data);
      c.header("Cache-Control", "no-store");
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", 'attachment; filename="menu-analytics.csv"');
      return c.body(csv);
    });
}
