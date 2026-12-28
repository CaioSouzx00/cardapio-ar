import { createHash, randomBytes } from "node:crypto";

export const SESSION_IDLE_MS = 30 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;

export function resolveSessionCookieName(secureCookies: boolean): string {
  return secureCookies ? "__Host-cardapio_session" : "cardapio_session";
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function computeSessionExpirations(now: Date): {
  expiresAt: Date;
  idleExpiresAt: Date;
} {
  return {
    expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_MS),
    idleExpiresAt: nextSessionIdleExpiry(now),
  };
}

export function nextSessionIdleExpiry(now: Date): Date {
  return new Date(now.getTime() + SESSION_IDLE_MS);
}
