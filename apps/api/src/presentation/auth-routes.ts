import { createHash, randomBytes } from "node:crypto";
import { deleteCookie, setCookie, getCookie } from "hono/cookie";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { loginRequestSchema } from "@cardapio/contracts";
import type { AuthRepository } from "../domain/auth.js";
import { verifyPassword } from "../application/password.js";
import { decryptTotpSecret, matchingTotpStep } from "../application/totp.js";
import { createLoginRateLimiter, type AppEnvironment } from "./http-guards.js";

const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const RATE_MAX_ACCOUNT_FAILURES = 5;
const RATE_MAX_CLIENT_FAILURES = 30;

export type AuthRouteOptions = {
  sessionCookieName: string;
  secureCookies: boolean;
  authEncryptionKey: Buffer;
  trustProxy: boolean;
};

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function dummyPasswordHash(): string {
  // Valid-format fixed dummy hash ensures unknown users still pay scrypt verification cost.
  return "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
}

export function createAuthRoutes(
  repository: AuthRepository,
  options: AuthRouteOptions,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  const limiter = createLoginRateLimiter();

  return new Hono<AppEnvironment>()
    .get("/health/live", (c) => c.json({ status: "ok" }))
    .post("/auth/login", async (c) => {
      const parsed = loginRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

      const email = parsed.data.email.toLowerCase();
      // Hono app.request() omits Node HttpBindings in unit tests, so guard c.env at runtime.
      const incoming = (c.env as Partial<HttpBindings> | undefined)?.incoming;
      const remoteAddress = options.trustProxy
        ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
        : incoming?.socket?.remoteAddress;
      const clientAddress = remoteAddress || "unknown";
      const accountRateKey = `account:${email}:${clientAddress}`;
      const clientRateKey = `client:${clientAddress}`;
      const rateKeys = [accountRateKey, clientRateKey];
      const now = Date.now();
      if (
        limiter.isLimited(accountRateKey, RATE_MAX_ACCOUNT_FAILURES, now) ||
        limiter.isLimited(clientRateKey, RATE_MAX_CLIENT_FAILURES, now)
      ) {
        return c.json({ error: "try_again_later" }, 429, { "Retry-After": "900" });
      }

      const user = await repository.findUserByEmail(email);
      const valid = user
        ? await verifyPassword(parsed.data.password, user.passwordHash)
        : await verifyPassword(parsed.data.password, dummyPasswordHash());
      const hasTotpSecret = Boolean(user?.totpSecretEncrypted);
      const totpSecret = user?.totpSecretEncrypted
        ? decryptTotpSecret(user.totpSecretEncrypted, options.authEncryptionKey)
        : "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
      const totpStep = matchingTotpStep(totpSecret, parsed.data.totpCode);
      if (!user || !user.active || !valid || !hasTotpSecret || totpStep === null) {
        for (const key of rateKeys) limiter.recordFailure(key, now);
        console.info(JSON.stringify({ event: "auth.login_failed", reason: "invalid_credentials" }));
        return c.json({ error: "invalid_credentials" }, 401);
      }

      const token = randomBytes(32).toString("base64url");
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + SESSION_ABSOLUTE_MS);
      const idleExpiresAt = new Date(createdAt.getTime() + SESSION_IDLE_MS);
      const sessionCreated = await repository.createSession({
        userId: user.id,
        tokenHash: tokenDigest(token),
        expiresAt,
        idleExpiresAt,
        totpStep,
      });
      if (!sessionCreated) {
        for (const key of rateKeys) limiter.recordFailure(key, now);
        console.info(JSON.stringify({ event: "auth.login_failed", reason: "invalid_credentials" }));
        return c.json({ error: "invalid_credentials" }, 401);
      }
      for (const key of rateKeys) limiter.clear(key);
      console.info(JSON.stringify({ event: "auth.login_succeeded", userId: user.id }));
      setCookie(c, options.sessionCookieName, token, {
        httpOnly: true,
        secure: options.secureCookies,
        sameSite: "Lax",
        path: "/",
        expires: expiresAt,
      });
      return c.json({ user: { email: user.email } });
    })
    .get("/auth/session", requireSession, (c) =>
      c.json({ user: { email: c.get("session").email } }),
    )
    .post("/auth/logout", requireSession, async (c) => {
      const token = getCookie(c, options.sessionCookieName);
      if (token) await repository.revokeSession(tokenDigest(token));
      console.info(
        JSON.stringify({ event: "auth.logout_succeeded", userId: c.get("session").userId }),
      );
      deleteCookie(c, options.sessionCookieName, {
        path: "/",
        secure: options.secureCookies,
        sameSite: "Lax",
      });
      return c.body(null, 204);
    })
    .get("/admin/me", requireSession, (c) => {
      const session = c.get("session");
      return c.json({ restaurantId: session.restaurantId, user: { email: session.email } });
    });
}
