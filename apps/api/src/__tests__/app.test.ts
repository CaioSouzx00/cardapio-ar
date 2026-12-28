import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { AuthenticatedSession, AuthRepository, AdminUser } from "../domain/auth.js";
import type { TableRepository } from "../domain/table.js";
import { createApp } from "../app.js";
import { hashPassword } from "../application/password.js";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  matchingTotpStep,
  totpCodeAtStep,
} from "../application/totp.js";

const ORIGIN = "http://localhost:5173";
const RESTAURANT_ID = "pilot-restaurant-configured-on-server";
const AUTH_KEY = Buffer.alloc(32, 17);
const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const encryptedTotp = encryptTotpSecret(TOTP_SECRET, AUTH_KEY);
const ENCRYPTED_TOTP = [encryptedTotp.nonce, encryptedTotp.tag, encryptedTotp.ciphertext]
  .map((part) => part.toString("base64url"))
  .join(".");
let passwordHash = "";

before(async () => {
  passwordHash = await hashPassword("correct horse battery staple");
});

class FakeRepository implements AuthRepository {
  user: AdminUser = {
    id: "admin-1",
    email: "owner@example.test",
    passwordHash: "",
    restaurantId: RESTAURANT_ID,
    active: true,
    totpSecretEncrypted: ENCRYPTED_TOTP,
  };
  session: AuthenticatedSession | null = null;
  tokenHash = "";
  revoked = false;
  expired = false;
  lastTotpStep = -1;

  async findUserByEmail(email: string) {
    return email === this.user.email ? { ...this.user, passwordHash } : null;
  }
  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    idleExpiresAt: Date;
    totpStep: number;
  }) {
    if (input.totpStep <= this.lastTotpStep) return false;
    this.lastTotpStep = input.totpStep;
    this.tokenHash = input.tokenHash;
    this.session = {
      id: "session-1",
      userId: input.userId,
      email: this.user.email,
      restaurantId: this.user.restaurantId,
      idleExpiresAt: input.idleExpiresAt,
      expiresAt: input.expiresAt,
    };
    return true;
  }
  async findAndRenewSession(tokenHash: string, now: Date, nextIdleExpiry: Date) {
    if (
      this.expired ||
      this.revoked ||
      tokenHash !== this.tokenHash ||
      !this.session ||
      this.session.expiresAt <= now ||
      this.session.idleExpiresAt <= now
    )
      return null;
    this.session.idleExpiresAt =
      nextIdleExpiry < this.session.expiresAt ? nextIdleExpiry : this.session.expiresAt;
    return this.session;
  }
  async revokeSession(tokenHash: string) {
    if (tokenHash === this.tokenHash) this.revoked = true;
  }
}

function appFor(repository: FakeRepository, secureCookies = false) {
  return createApp(repository, {
    publicAppOrigin: ORIGIN,
    secureCookies,
    authEncryptionKey: AUTH_KEY,
    trustProxy: false,
  });
}

function loginBody(email: string, password: string, step = Math.floor(Date.now() / 30_000)) {
  return JSON.stringify({ email, password, totpCode: totpCodeAtStep(TOTP_SECRET, step) });
}

describe("admin authentication", () => {
  it("generates RFC 6238 TOTP values and protects the seed with authenticated encryption", () => {
    const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    assert.equal(totpCodeAtStep(rfcSecret, 1), "287082");
    assert.equal(matchingTotpStep(rfcSecret, "287082", 59_000), 1);
    const encrypted = encryptTotpSecret(rfcSecret, AUTH_KEY);
    const encoded = [encrypted.nonce, encrypted.tag, encrypted.ciphertext]
      .map((part) => part.toString("base64url"))
      .join(".");
    assert.equal(decryptTotpSecret(encoded, AUTH_KEY), rfcSecret);
    assert.throws(() => decryptTotpSecret(encoded, Buffer.alloc(32, 19)));
  });

  it("rejects anonymous access to protected data", async () => {
    const response = await appFor(new FakeRepository()).request("/admin/me");
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
  });

  it("logs in, issues a protected cookie, binds the configured restaurant and logs out", async () => {
    const repository = new FakeRepository();
    const app = appFor(repository, true);
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("OWNER@example.test", "correct horse battery staple"),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /__Host-cardapio_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookiePair = setCookie.split(";")[0]!;

    const admin = await app.request("/admin/me", { headers: { Cookie: cookiePair } });
    assert.equal(admin.status, 200);
    assert.deepEqual(await admin.json(), {
      restaurantId: RESTAURANT_ID,
      user: { email: "owner@example.test" },
    });

    const logout = await app.request("/auth/logout", {
      method: "POST",
      headers: { Origin: ORIGIN, Cookie: cookiePair },
    });
    assert.equal(logout.status, 204);
    assert.equal(repository.revoked, true);
    const afterLogout = await app.request("/admin/me", { headers: { Cookie: cookiePair } });
    assert.equal(afterLogout.status, 401);
  });

  it("returns the same credential error for unknown users and wrong passwords", async () => {
    const repository = new FakeRepository();
    const app = appFor(repository);
    const unknown = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("missing@example.test", "correct horse battery staple"),
    });
    const wrong = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "wrong password value"),
    });
    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.deepEqual(await unknown.json(), await wrong.json());
  });

  it("rejects malformed input and cross-origin state changes", async () => {
    const app = appFor(new FakeRepository());
    const body = JSON.parse(
      loginBody("owner@example.test", "correct horse battery staple"),
    ) as Record<string, string>;
    const invalid = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, restaurantId: "attacker-choice" }),
    });
    const crossOrigin = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "correct horse battery staple"),
    });
    assert.equal(invalid.status, 400);
    assert.equal(crossOrigin.status, 403);
  });

  it("limits repeated failures and treats expired sessions as anonymous", async () => {
    const repository = new FakeRepository();
    const app = appFor(repository);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.request("/auth/login", {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: loginBody("limited@example.test", "wrong password value"),
      });
      assert.equal(response.status, 401);
    }
    const limited = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("limited@example.test", "wrong password value"),
    });
    assert.equal(limited.status, 429);

    const secureRepo = new FakeRepository();
    const secureApp = appFor(secureRepo);
    const login = await secureApp.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "correct horse battery staple"),
    });
    const cookiePair = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    secureRepo.expired = true;
    const expired = await secureApp.request("/auth/session", { headers: { Cookie: cookiePair } });
    assert.equal(expired.status, 401);
    assert.deepEqual(await expired.json(), { error: "session_expired" });
  });

  it("rejects both idle-expired and absolute-expired sessions", async () => {
    for (const expiry of ["idleExpiresAt", "expiresAt"] as const) {
      const repository = new FakeRepository();
      const app = appFor(repository);
      const login = await app.request("/auth/login", {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: loginBody("owner@example.test", "correct horse battery staple"),
      });
      const cookiePair = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
      if (repository.session) repository.session[expiry] = new Date(Date.now() - 1);
      const response = await app.request("/admin/me", { headers: { Cookie: cookiePair } });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: "session_expired" });
    }
  });

  it("consumes a TOTP code once to prevent replay", async () => {
    const repository = new FakeRepository();
    const app = appFor(repository);
    const body = loginBody("owner@example.test", "correct horse battery staple");
    const headers = { Origin: ORIGIN, "Content-Type": "application/json" };
    const first = await app.request("/auth/login", { method: "POST", headers, body });
    const replay = await app.request("/auth/login", { method: "POST", headers, body });
    assert.equal(first.status, 200);
    assert.equal(replay.status, 401);
  });

  it("compresses large public menu responses and honors weak ETags on revalidation", async () => {
    const token = "A".repeat(43);
    const tableRepo: TableRepository = {
      async list() {
        return [];
      },
      async create() {
        throw new Error("not implemented");
      },
      async setActive() {
        return null;
      },
      async rotateToken() {
        return null;
      },
      async resolve(candidate) {
        if (candidate !== token) return null;
        return {
          restaurantId: RESTAURANT_ID,
          restaurantName: "Restaurante Piloto",
          tableName: "Mesa 01",
          version: "2026-12-27T10:00:00.000Z",
          dishes: Array.from({ length: 12 }, (_, idx) => ({
            id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
            name: `Prato Especial ${idx + 1}`,
            description: "Descrição detalhada do prato para validar compressão gzip e cache ETag.",
            priceCents: 4500 + idx * 100,
            category: "prato_principal" as const,
            coverImageUrl: null,
            publishedModel: null,
          })),
        };
      },
    };

    const app = createApp(
      new FakeRepository(),
      {
        publicAppOrigin: ORIGIN,
        secureCookies: false,
        authEncryptionKey: AUTH_KEY,
        trustProxy: false,
      },
      undefined,
      tableRepo,
    );

    const first = await app.request(`/public/tables/${token}`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-encoding"), "gzip");
    const etag = first.headers.get("etag");
    assert.ok(etag && etag.startsWith('W/"'));

    const revalidated = await app.request(`/public/tables/${token}`, {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": etag },
    });
    assert.equal(revalidated.status, 304);
  });
});
