import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { tableInputSchema } from "@cardapio/contracts";
import type { DiningTable, TableRepository } from "../domain/table.js";
import type { AppEnvironment } from "./http-guards.js";

export function createTableRoutes(
  tableRepository: TableRepository | undefined,
  publicAppOrigin: string,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  const publicBase = publicAppOrigin.replace(/\/$/, "");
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
      if (!tableRepository || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
        return c.json({ error: "menu_unavailable" }, 404);
      }
      const result = await tableRepository.resolve(token);
      if (!result) return c.json({ error: "menu_unavailable" }, 404);
      c.header("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=30");
      c.header("Vary", "Accept-Encoding");
      const payload = {
        restaurantName: result.restaurantName,
        tableName: result.tableName,
        dishes: result.dishes,
      };
      const etag = `"${createHash("sha256").update(result.version).update(JSON.stringify(payload)).digest("base64url")}"`;
      c.header("ETag", etag);
      const ifNoneMatch = c.req.header("If-None-Match");
      if (ifNoneMatch && ifNoneMatch.replace(/^W\//, "") === etag) {
        return c.body(null, 304);
      }
      return c.json(payload);
    })
    .get("/admin/tables", requireSession, async (c) => {
      if (!tableRepository) return c.json({ error: "not_found" }, 404);
      return c.json((await tableRepository.list(c.get("session").restaurantId)).map(toTableDto));
    })
    .post("/admin/tables", requireSession, async (c) => {
      const parsed = tableInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
      if (!tableRepository) return c.json({ error: "not_found" }, 404);
      const table = await tableRepository.create(
        c.get("session").restaurantId,
        parsed.data.name.normalize("NFC").trim(),
        randomBytes(32).toString("base64url"),
      );
      return c.json(toTableDto(table), 201);
    })
    .patch("/admin/tables/:id/active", requireSession, async (c) => {
      const id = c.req.param("id");
      if (!id) return c.json({ error: "not_found" }, 404);
      const body = (await c.req.json().catch(() => null)) as unknown;
      if (
        !body ||
        typeof body !== "object" ||
        !("active" in body) ||
        typeof body.active !== "boolean"
      ) {
        return c.json({ error: "invalid_request" }, 400);
      }
      if (!tableRepository) return c.json({ error: "not_found" }, 404);
      const table = await tableRepository.setActive(c.get("session").restaurantId, id, body.active);
      return table ? c.json(toTableDto(table)) : c.json({ error: "not_found" }, 404);
    })
    .post("/admin/tables/:id/rotate", requireSession, async (c) => {
      const id = c.req.param("id");
      if (!id || !tableRepository) return c.json({ error: "not_found" }, 404);
      const table = await tableRepository.rotateToken(
        c.get("session").restaurantId,
        id,
        randomBytes(32).toString("base64url"),
      );
      return table ? c.json(toTableDto(table)) : c.json({ error: "not_found" }, 404);
    });
}
