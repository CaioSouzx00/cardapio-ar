import { deleteCookie, getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono";
import type { AuthRepository } from "../../../domain/auth.js";
import type { AppEnvironment } from "../../../shared/http/app-environment.js";
import { nextSessionIdleExpiry, tokenDigest } from "../application/session-policy.js";

export function createRequireSession(options: {
  repository: AuthRepository;
  sessionCookieName: string;
  secureCookies: boolean;
}): MiddlewareHandler<AppEnvironment> {
  return async (c, next) => {
    const token = getCookie(c, options.sessionCookieName);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const now = new Date();
    const session = await options.repository.findAndRenewSession(
      tokenDigest(token),
      now,
      nextSessionIdleExpiry(now),
    );
    if (!session) {
      deleteCookie(c, options.sessionCookieName, {
        path: "/",
        secure: options.secureCookies,
        sameSite: "Lax",
      });
      return c.json({ error: "session_expired" }, 401);
    }
    c.set("session", session);
    await next();
  };
}
