import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { HttpBindings } from "@hono/node-server";
import {
  tableActiveInputSchema,
  tableInputSchema,
  viewerFallbackEventInputSchema,
} from "@cardapio/contracts";
import {
  createFixedWindowRateLimiter,
  parseJsonSafely,
  type AppEnvironment,
} from "../../../shared/http/http-guards.js";
import { parseUuidParam } from "../../../shared/http/parse-params.js";
import type { TableUseCases } from "../application/tables.js";
import { PUBLIC_TOKEN_PATTERN, type DiningTable } from "../domain/table.js";

const FALLBACK_RATE_WINDOW_MS = 60_000;
const FALLBACK_MAX_PER_CLIENT = 30;
const FALLBACK_MAX_PER_TABLE = 60;
const FALLBACK_MAX_BODY_BYTES = 256;

export function createTableRoutes(
  tables: TableUseCases,
  publicAppOrigin: string,
  requireSession: MiddlewareHandler<AppEnvironment>,
  options?: { trustProxy?: boolean },
) {
  const publicBase = publicAppOrigin.replace(/\/$/, "");
  const fallbackLimiter = createFixedWindowRateLimiter({ windowMs: FALLBACK_RATE_WINDOW_MS });
  const toTableDto = (t: DiningTable) => ({
    id: t.id,
    name: t.name,
    active: t.active,
    publicUrl: `${publicBase}/menu/${t.token}`,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  });

  return new Hono<AppEnvironment>()
    .get("/public/tables/:token", async (c) => {
      const token = c.req.param("token");
      const resolved = token ? await tables.resolvePublicMenu(token) : null;
      if (!resolved) return c.json({ error: "menu_unavailable" }, 404);

      c.header("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=30");
      c.header("Vary", "Accept-Encoding");
      c.header("ETag", resolved.etag);
      const ifNoneMatch = c.req.header("If-None-Match");
      if (ifNoneMatch && ifNoneMatch.replace(/^W\//, "") === resolved.etag) {
        return c.body(null, 304);
      }
      return c.json(resolved.payload);
    })
    .post("/public/tables/:token/viewer-fallback", async (c) => {
      c.header("Cache-Control", "no-store");
      const token = c.req.param("token");
      if (!token || !PUBLIC_TOKEN_PATTERN.test(token)) {
        return c.json({ error: "menu_unavailable" }, 404);
      }

      const rawText = await c.req.text();
      if (rawText.length > FALLBACK_MAX_BODY_BYTES) {
        return c.json({ error: "invalid_request" }, 400);
      }
      const rawBody = await parseJsonSafely(rawText);
      const parsed = viewerFallbackEventInputSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: "invalid_request" }, 400);
      }

      const incoming = (c.env as Partial<HttpBindings> | undefined)?.incoming;
      const remoteAddress = options?.trustProxy
        ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
        : incoming?.socket?.remoteAddress;
      const clientAddress = remoteAddress || "unknown";
      const now = Date.now();
      if (!fallbackLimiter.consume(`client:${clientAddress}`, FALLBACK_MAX_PER_CLIENT, now)) {
        return c.json({ error: "try_again_later" }, 429, { "Retry-After": "60" });
      }

      const table = await tables.resolvePublicTable(token);
      if (!table) return c.json({ error: "menu_unavailable" }, 404);
      if (!fallbackLimiter.consume(`token:${token}`, FALLBACK_MAX_PER_TABLE, now)) {
        return c.json({ error: "try_again_later" }, 429, { "Retry-After": "60" });
      }

      tables.recordViewerFallback(table.restaurantId, parsed.data.category);
      return c.body(null, 204);
    })
    .get("/public/tables/:token/models/:artifactId", async (c) => {
      const token = c.req.param("token");
      const artifactId = parseUuidParam(c, "artifactId");
      const resolved =
        token && artifactId ? await tables.resolvePublicModel(token, artifactId) : null;
      if (!resolved) return c.json({ error: "not_found" }, 404);

      c.header("Content-Type", "model/gltf-binary");
      c.header("Cache-Control", "public, max-age=31536000, immutable");
      c.header("X-Content-Type-Options", "nosniff");
      c.header(
        "Content-Disposition",
        `inline; filename="dish-model-v${resolved.asset.artifactVersion}.glb"`,
      );
      c.header("ETag", resolved.etag);

      const ifNoneMatch = c.req.header("If-None-Match");
      if (ifNoneMatch && ifNoneMatch.replace(/^W\//, "") === resolved.etag) {
        return c.body(null, 304);
      }

      const { content } = resolved;
      return c.body(new Uint8Array(content.buffer, content.byteOffset, content.byteLength));
    })
    .get("/admin/tables", requireSession, async (c) => {
      return c.json((await tables.list(c.get("session").restaurantId)).map(toTableDto));
    })
    .post("/admin/tables", requireSession, async (c) => {
      const parsed = tableInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
      const table = await tables.create(c.get("session").restaurantId, parsed.data.name);
      return c.json(toTableDto(table), 201);
    })
    .patch("/admin/tables/:id/active", requireSession, async (c) => {
      const id = parseUuidParam(c, "id");
      if (!id) return c.json({ error: "invalid_request" }, 400);
      const parsed = tableActiveInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
      const table = await tables.setActive(c.get("session").restaurantId, id, parsed.data.active);
      return table ? c.json(toTableDto(table)) : c.json({ error: "not_found" }, 404);
    })
    .post("/admin/tables/:id/rotate", requireSession, async (c) => {
      const id = parseUuidParam(c, "id");
      if (!id) return c.json({ error: "invalid_request" }, 400);
      const table = await tables.rotateToken(c.get("session").restaurantId, id);
      return table ? c.json(toTableDto(table)) : c.json({ error: "not_found" }, 404);
    });
}
