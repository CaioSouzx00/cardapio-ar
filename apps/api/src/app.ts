import { createHash, randomBytes } from "node:crypto";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { dishInputSchema, dishListQuerySchema, loginRequestSchema } from "@cardapio/contracts";
import type { AuthRepository, AuthenticatedSession } from "./domain/auth.js";
import type { DishRepository } from "./domain/dish.js";
import { DishConflictError } from "./domain/dish.js";
import { DishUseCases } from "./application/dishes.js";
import { verifyPassword } from "./application/password.js";
import { decryptTotpSecret, matchingTotpStep } from "./application/totp.js";
import type { TableRepository } from "./domain/table.js";

const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILURES = 5;
const RATE_MAX_CLIENT_FAILURES = 30;
const RATE_MAX_KEYS = 10_000;
const failures = new Map<string, { count: number; resetAt: number }>();

type Dependencies = { publicAppOrigin: string; publicRestaurantId?: string; secureCookies: boolean; authEncryptionKey: Buffer; trustProxy: boolean };
type Variables = { session: AuthenticatedSession };
type AppEnvironment = { Bindings: HttpBindings; Variables: Variables };

function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isRateLimited(key: string, now: number, limit = RATE_MAX_FAILURES): boolean {
  for (const [candidate, entry] of failures) {
    if (entry.resetAt <= now) failures.delete(candidate);
  }
  const current = failures.get(key);
  if (!current && failures.size >= RATE_MAX_KEYS) return true;
  if (!current) return false;
  return current.count >= limit;
}

function recordFailure(key: string, now: number): void {
  for (const [candidate, entry] of failures) {
    if (entry.resetAt <= now) failures.delete(candidate);
  }
  const current = failures.get(key);
  if (!current && failures.size >= RATE_MAX_KEYS) return;
  if (!current || current.resetAt <= now) failures.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
  else current.count += 1;
}

export function createApp(repository: AuthRepository, dependencies: Dependencies, dishRepository?: DishRepository, tableRepository?: TableRepository) {
  const app = new Hono<AppEnvironment>();
  const sessionCookieName = dependencies.secureCookies ? "__Host-cardapio_session" : "cardapio_session";
  app.onError((error, c) => {
    if (error instanceof DishConflictError) return c.json({ error: "dish_conflict" }, 409);
    console.error(JSON.stringify({ event: "api.request_failed", errorType: error.name }));
    return c.json({ error: "internal_error" }, 500);
  });

  app.use("/auth/*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) && c.req.header("Origin") !== dependencies.publicAppOrigin) {
      c.header("Cache-Control", "no-store");
      return c.json({ error: "forbidden_origin" }, 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.use("/admin/*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) && c.req.header("Origin") !== dependencies.publicAppOrigin) {
      c.header("Cache-Control", "no-store");
      return c.json({ error: "forbidden_origin" }, 403);
    }
    await next();
    c.header("Cache-Control", "no-store");
  });

  const requireSession: MiddlewareHandler<AppEnvironment> = async (c, next) => {
    const token = getCookie(c, sessionCookieName);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const now = new Date();
    const session = await repository.findAndRenewSession(tokenDigest(token), now, new Date(now.getTime() + SESSION_IDLE_MS));
    if (!session) {
      deleteCookie(c, sessionCookieName, { path: "/", secure: dependencies.secureCookies, sameSite: "Lax" });
      return c.json({ error: "session_expired" }, 401);
    }
    c.set("session", session);
    await next();
  };

  const dishes = dishRepository ? new DishUseCases(dishRepository) : null;
  const publicBase = dependencies.publicAppOrigin.replace(/\/$/, "");
  const publicTableDto = (t: import("./domain/table.js").DiningTable) => ({ id:t.id,name:t.name,active:t.active,publicUrl:`${publicBase}/menu/${t.token}`,createdAt:t.createdAt.toISOString(),updatedAt:t.updatedAt.toISOString() });
  const publicRoutes = app.get("/dishes", async (c) => {
    if (!dishes) return c.json({ error: "not_found" }, 404);
    const parsed = dishListQuerySchema.safeParse({ category: c.req.query("category") });
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    if (!dependencies.publicRestaurantId) return c.json({ error: "not_found" }, 404);
    const result = await dishes.list(dependencies.publicRestaurantId, true, parsed.data.category);
    return c.json(result.map(toDishDto));
  });

  const routes = app
    .get("/public/tables/:token", async (c) => {
      if (!tableRepository || !/^[A-Za-z0-9_-]{43}$/.test(c.req.param("token"))) return c.json({ error:"menu_unavailable" },404);
      const result = await tableRepository.resolve(c.req.param("token"));
      if (!result) return c.json({ error:"menu_unavailable" },404);
      c.header("Cache-Control","public, max-age=30, s-maxage=60, stale-while-revalidate=30");
      c.header("Vary","Accept-Encoding");
      const payload={restaurantName:result.restaurantName,tableName:result.tableName,dishes:result.dishes};
      const etag=`"${createHash("sha256").update(result.version).update(JSON.stringify(payload)).digest("base64url")}"`;
      c.header("ETag",etag);
      if(c.req.header("If-None-Match")===etag)return c.body(null,304);
      return c.json(payload);
    })
    .get("/health/live", (c) => c.json({ status: "ok" }))
    .post("/auth/login", async (c) => {
    const parsed = loginRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const email = parsed.data.email.toLowerCase();
    const remoteAddress = dependencies.trustProxy
      ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
      : c.env?.incoming?.socket.remoteAddress;
    const clientAddress = remoteAddress || "unknown";
    const accountRateKey = `account:${email}:${clientAddress}`;
    const clientRateKey = `client:${clientAddress}`;
    const now = Date.now();
    if (isRateLimited(accountRateKey, now) || isRateLimited(clientRateKey, now, RATE_MAX_CLIENT_FAILURES)) return c.json({ error: "try_again_later" }, 429, { "Retry-After": "900" });

    const user = await repository.findUserByEmail(email);
    const valid = user ? await verifyPassword(parsed.data.password, user.passwordHash) : await verifyPassword(parsed.data.password, dummyPasswordHash());
    const hasTotpSecret = Boolean(user?.totpSecretEncrypted);
    const totpSecret = user?.totpSecretEncrypted
      ? decryptTotpSecret(user.totpSecretEncrypted, dependencies.authEncryptionKey)
      : "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    const totpStep = matchingTotpStep(totpSecret, parsed.data.totpCode);
    if (!user || !user.active || !valid || !hasTotpSecret || totpStep === null) {
      recordFailure(accountRateKey, now); recordFailure(clientRateKey, now);
      console.info(JSON.stringify({ event: "auth.login_failed", reason: "invalid_credentials" }));
      return c.json({ error: "invalid_credentials" }, 401);
    }

    const token = randomBytes(32).toString("base64url");
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + SESSION_ABSOLUTE_MS);
    const idleExpiresAt = new Date(createdAt.getTime() + SESSION_IDLE_MS);
    const sessionCreated = await repository.createSession({ userId: user.id, tokenHash: tokenDigest(token), expiresAt, idleExpiresAt, totpStep });
    if (!sessionCreated) {
      recordFailure(accountRateKey, now); recordFailure(clientRateKey, now);
      console.info(JSON.stringify({ event: "auth.login_failed", reason: "invalid_credentials" }));
      return c.json({ error: "invalid_credentials" }, 401);
    }
    failures.delete(accountRateKey); failures.delete(clientRateKey);
    console.info(JSON.stringify({ event: "auth.login_succeeded", userId: user.id }));
    setCookie(c, sessionCookieName, token, {
      httpOnly: true, secure: dependencies.secureCookies, sameSite: "Lax", path: "/", expires: expiresAt,
    });
    return c.json({ user: { email: user.email } });
    })
    .get("/auth/session", requireSession, (c) => c.json({ user: { email: c.get("session").email } }))
    .post("/auth/logout", requireSession, async (c) => {
      const token = getCookie(c, sessionCookieName);
      if (token) await repository.revokeSession(tokenDigest(token));
      console.info(JSON.stringify({ event: "auth.logout_succeeded", userId: c.get("session").userId }));
      deleteCookie(c, sessionCookieName, { path: "/", secure: dependencies.secureCookies, sameSite: "Lax" });
      return c.body(null, 204);
    })
    .get("/admin/me", requireSession, (c) => {
      const session = c.get("session");
      return c.json({ restaurantId: session.restaurantId, user: { email: session.email } });
    });

  const adminRoutes = routes
    .get("/admin/tables", requireSession, async c => tableRepository ? c.json((await tableRepository.list(c.get("session").restaurantId)).map(publicTableDto)) : c.json({error:"not_found"},404))
    .post("/admin/tables", requireSession, async c => {
      const parsed = (await import("@cardapio/contracts")).tableInputSchema.safeParse(await c.req.json().catch(()=>null));
      if (!parsed.success) return c.json({error:"invalid_request"},400);
      if (!tableRepository) return c.json({error:"not_found"},404);
      const table = await tableRepository.create(c.get("session").restaurantId, parsed.data.name.normalize("NFC").trim(), randomBytes(32).toString("base64url"));
      return c.json(publicTableDto(table),201);
    })
    .patch("/admin/tables/:id/active", requireSession, async c => {
      const body = await c.req.json().catch(()=>null) as unknown; if (!body || typeof body !== "object" || !("active" in body) || typeof body.active !== "boolean") return c.json({error:"invalid_request"},400);
      if (!tableRepository) return c.json({error:"not_found"},404);
      const table = await tableRepository.setActive(c.get("session").restaurantId,c.req.param("id"),(body as {active:boolean}).active);
      return table ? c.json(publicTableDto(table)) : c.json({error:"not_found"},404);
    })
    .post("/admin/tables/:id/rotate", requireSession, async c => {
      if (!tableRepository) return c.json({error:"not_found"},404);
      const table = await tableRepository.rotateToken(c.get("session").restaurantId,c.req.param("id"),randomBytes(32).toString("base64url"));
      return table ? c.json(publicTableDto(table)) : c.json({error:"not_found"},404);
    })
    .get("/admin/dishes", requireSession, async (c) => {
      if (!dishes) return c.json({ error: "not_found" }, 404);
      const parsed = dishListQuerySchema.safeParse({ category: c.req.query("category") });
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
      const result = await dishes.list(c.get("session").restaurantId, false, parsed.data.category);
      return c.json(result.map(toDishDto));
    })
    .get("/admin/dishes/:id", requireSession, async (c) => {
      if (!dishes) return c.json({ error: "not_found" }, 404);
      const dish = await dishes.get(c.get("session").restaurantId, c.req.param("id"));
      return dish ? c.json(toDishDto(dish)) : c.json({ error: "not_found" }, 404);
    })
    .post("/admin/dishes", requireSession, async (c) => {
      if (!dishes) return c.json({ error: "not_found" }, 404);
      const parsed = dishInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request", fields: parsed.error.flatten().fieldErrors }, 400);
      const dish = await dishes.create(c.get("session").restaurantId, parsed.data);
      return c.json(toDishDto(dish), 201);
    })
    .put("/admin/dishes/:id", requireSession, async (c) => {
      if (!dishes) return c.json({ error: "not_found" }, 404);
      const parsed = dishInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request", fields: parsed.error.flatten().fieldErrors }, 400);
      const dish = await dishes.update(c.get("session").restaurantId, c.req.param("id"), parsed.data);
      return dish ? c.json(toDishDto(dish)) : c.json({ error: "not_found" }, 404);
    })
    .delete("/admin/dishes/:id", requireSession, async (c) => {
      if (!dishes) return c.json({ error: "not_found" }, 404);
      const result = await dishes.deactivate(c.get("session").restaurantId, c.req.param("id"));
      return result === "not_found" ? c.json({ error: "not_found" }, 404) : c.body(null, 204);
    });

  void publicRoutes;
  return adminRoutes;
}

export type ApiType = ReturnType<typeof createApp>;

function toDishDto(dish: import("./domain/dish.js").Dish) {
  return { id: dish.id, name: dish.name, description: dish.description, priceCents: dish.priceCents, category: dish.category, coverImageUrl: dish.coverImageUrl, active: dish.active, createdAt: dish.createdAt.toISOString(), updatedAt: dish.updatedAt.toISOString() };
}

function dummyPasswordHash(): string {
  // Valid-format fixed dummy hash ensures unknown users still pay scrypt verification cost.
  return "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
}
