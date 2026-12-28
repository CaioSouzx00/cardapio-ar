import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type {
  AuthenticatedSession,
  AuthRepository,
  AdminUser,
} from "../modules/auth/domain/auth.js";
import type {
  CaptureReadRepository,
  CaptureWriteRepository,
} from "../modules/captures/domain/capture.js";
import type { Dish, DishRepository } from "../modules/dishes/domain/dish.js";
import type { ModelPublicationRepository } from "../modules/models/domain/model-publication.js";
import type { TableRepository } from "../modules/tables/domain/table.js";
import type {
  PublicMenuAnalyticsContext,
  PublicMenuAnalyticsRepository,
  PublicMenuAnalyticsRow,
} from "../modules/analytics/domain/public-menu-analytics.js";
import type { PublicMenuAnalyticsEventInput } from "@cardapio/contracts";
import { createApp } from "../app.js";
import { parseApiConfig } from "../config.js";
import { TableUseCases } from "../modules/tables/application/tables.js";
import { PublicMenuCache } from "../shared/cache/public-menu-cache.js";
import { hashPassword } from "../modules/auth/application/password.js";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  matchingTotpStep,
  totpCodeAtStep,
} from "../modules/auth/application/totp.js";
import { DomainError } from "../shared/errors/domain-error.js";
import { mergeErrorStatusMaps } from "../shared/http/error-mapper.js";
import { createJsonLogger, noopLogger, type Logger } from "../shared/logging/logger.js";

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

function stubDishRepo(): DishRepository {
  return {
    async list() {
      return [];
    },
    async findById() {
      return null;
    },
    async create() {
      throw new Error("not implemented");
    },
    async update() {
      return null;
    },
    async deactivate() {
      return "not_found";
    },
  };
}

function stubTableRepo(): TableRepository {
  return {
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
    async resolve() {
      return null;
    },
    async resolveModel() {
      return null;
    },
  };
}

function stubCaptureReadRepo(): CaptureReadRepository {
  return {
    async dishExists() {
      return false;
    },
    async listByDish() {
      return [];
    },
    async listDishProcessingStatuses() {
      return [];
    },
    async findDishProcessingStatus() {
      return null;
    },
    async findById() {
      return null;
    },
    async findProcessingJob() {
      return null;
    },
    async findModelArtifact() {
      return null;
    },
    async findPhoto() {
      return null;
    },
  };
}

function stubCaptureWriteRepo(): CaptureWriteRepository {
  return {
    async createOrResumeDraft() {
      return null;
    },
    async upsertDraftPhoto() {
      return { kind: "not_found" };
    },
    async deleteDraftPhoto() {
      return { kind: "not_found" };
    },
    async submitCapture() {
      return { kind: "not_found" };
    },
    async reprocessCapture() {
      return { kind: "not_found" };
    },
  };
}

function stubModelPublicationRepo(): ModelPublicationRepository {
  return {
    async getDishModelOverview() {
      return null;
    },
    async findArtifactById() {
      return null;
    },
    async publishArtifact() {
      return { kind: "not_found" };
    },
    async unpublishDishModel() {
      return { kind: "not_found" };
    },
    async rejectArtifact() {
      return { kind: "not_found" };
    },
  };
}

function stubPublicMenuAnalyticsRepo(): PublicMenuAnalyticsRepository {
  return {
    async record() {
      return true;
    },
    async aggregate() {
      return [];
    },
    async deleteExpired() {
      return 0;
    },
  };
}

function buildTestApp(options: {
  repository: AuthRepository;
  secureCookies?: boolean;
  dishes?: DishRepository;
  tables?: TableRepository;
  publicMenuAnalytics?: PublicMenuAnalyticsRepository;
  publicMenuCache?: PublicMenuCache;
  readiness?: {
    checkDatabase: () => Promise<boolean>;
    checkRedis: (() => Promise<boolean>) | null;
  };
  logger?: Logger;
}) {
  return createApp({
    config: {
      publicAppOrigin: ORIGIN,
      publicRestaurantId: RESTAURANT_ID,
      secureCookies: options.secureCookies ?? false,
      authEncryptionKey: AUTH_KEY,
      trustProxy: false,
    },
    repositories: {
      auth: options.repository,
      dishes: options.dishes ?? stubDishRepo(),
      tables: options.tables ?? stubTableRepo(),
      captureRead: stubCaptureReadRepo(),
      captureWrite: stubCaptureWriteRepo(),
      modelPublication: stubModelPublicationRepo(),
      publicMenuAnalytics: options.publicMenuAnalytics ?? stubPublicMenuAnalyticsRepo(),
    },
    storage: {
      photos: { save: async () => {}, read: async () => null, remove: async () => {} },
      models: { read: async () => null },
    },
    publicMenuCache: options.publicMenuCache ?? new PublicMenuCache(),
    outboxDispatcher: null,
    readiness: options.readiness ?? {
      checkDatabase: async () => true,
      checkRedis: null,
    },
    logger: options.logger ?? noopLogger,
  });
}

function appFor(repository: FakeRepository, secureCookies = false) {
  return buildTestApp({ repository, secureCookies });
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
      async resolveModel() {
        return null;
      },
      async resolve(candidate) {
        if (candidate !== token) return null;
        return {
          tableId: "44444444-4444-4444-8444-444444444444",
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

    const app = buildTestApp({
      repository: new FakeRepository(),
      tables: tableRepo,
    });

    const first = await app.request(`/public/tables/${token}`, {
      headers: {
        "Accept-Encoding": "gzip",
        "X-Correlation-ID": "11111111-1111-4111-8111-111111111111",
      },
    });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-correlation-id"), "11111111-1111-4111-8111-111111111111");
    assert.equal(first.headers.get("content-encoding"), "gzip");
    const etag = first.headers.get("etag");
    assert.ok(etag && etag.startsWith('W/"'));

    const revalidated = await app.request(`/public/tables/${token}`, {
      headers: {
        "Accept-Encoding": "gzip",
        "If-None-Match": etag,
        "X-Correlation-ID": "customer@example.test",
      },
    });
    assert.equal(revalidated.status, 304);
    assert.match(
      revalidated.headers.get("x-correlation-id") ?? "",
      /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
    );
  });

  it("validates :id params on dishes and tables with uuidParamSchema (400 invalid_request)", async () => {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const assertPgUuid = (id: string) => {
      if (!uuidPattern.test(id)) {
        throw Object.assign(new Error(`invalid input syntax for type uuid: "${id}"`), {
          code: "22P02",
        });
      }
    };

    const dishRepo: DishRepository = {
      async list() {
        return [];
      },
      async findById(_restaurantId, id) {
        assertPgUuid(id);
        return null;
      },
      async create() {
        throw new Error("not implemented");
      },
      async update(_restaurantId, id) {
        assertPgUuid(id);
        return null;
      },
      async deactivate(_restaurantId, id) {
        assertPgUuid(id);
        return "not_found";
      },
    };

    const tableRepo: TableRepository = {
      async list() {
        return [];
      },
      async create() {
        throw new Error("not implemented");
      },
      async setActive(_restaurantId, id) {
        assertPgUuid(id);
        return null;
      },
      async rotateToken(_restaurantId, id) {
        assertPgUuid(id);
        return null;
      },
      async resolve() {
        return null;
      },
      async resolveModel() {
        return null;
      },
    };

    const authRepo = new FakeRepository();
    const app = buildTestApp({
      repository: authRepo,
      dishes: dishRepo,
      tables: tableRepo,
    });

    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "correct horse battery staple"),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    const getDishRes = await app.request("/admin/dishes/not-a-uuid", {
      headers: { Cookie: cookie },
    });
    assert.equal(getDishRes.status, 400);
    assert.deepEqual(await getDishRes.json(), { error: "invalid_request" });

    const putDishRes = await app.request("/admin/dishes/not-a-uuid", {
      method: "PUT",
      headers: { Origin: ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Prato",
        description: "",
        priceCents: 1000,
        category: "entrada",
        coverImageUrl: null,
      }),
    });
    assert.equal(putDishRes.status, 400);
    assert.deepEqual(await putDishRes.json(), { error: "invalid_request" });

    const delDishRes = await app.request("/admin/dishes/not-a-uuid", {
      method: "DELETE",
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    assert.equal(delDishRes.status, 400);
    assert.deepEqual(await delDishRes.json(), { error: "invalid_request" });

    const patchTableRes = await app.request("/admin/tables/not-a-uuid/active", {
      method: "PATCH",
      headers: { Origin: ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    });
    assert.equal(patchTableRes.status, 400);
    assert.deepEqual(await patchTableRes.json(), { error: "invalid_request" });

    const rotateTableRes = await app.request("/admin/tables/not-a-uuid/rotate", {
      method: "POST",
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    assert.equal(rotateTableRes.status, 400);
    assert.deepEqual(await rotateTableRes.json(), { error: "invalid_request" });
  });

  it("validates PATCH /admin/tables/:id/active body with tableActiveInputSchema", async () => {
    const tableId = "00000000-0000-4000-8000-000000000010";
    const tableRepo: TableRepository = {
      async list() {
        return [];
      },
      async create() {
        throw new Error("not implemented");
      },
      async setActive(restaurantId, id, active) {
        if (restaurantId !== RESTAURANT_ID || id !== tableId) return null;
        return {
          id,
          restaurantId,
          name: "Mesa 1",
          token: "T".repeat(43),
          active,
          createdAt: new Date("2026-12-27T10:00:00.000Z"),
          updatedAt: new Date("2026-12-27T10:00:00.000Z"),
        };
      },
      async rotateToken() {
        return null;
      },
      async resolve() {
        return null;
      },
      async resolveModel() {
        return null;
      },
    };

    const app = buildTestApp({
      repository: new FakeRepository(),
      tables: tableRepo,
    });

    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "correct horse battery staple"),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    for (const rawBody of [
      "{",
      JSON.stringify({}),
      JSON.stringify({ active: "true" }),
      JSON.stringify({ active: false, unknownField: "ignored" }),
    ]) {
      const res = await app.request(`/admin/tables/${tableId}/active`, {
        method: "PATCH",
        headers: { Origin: ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
        body: rawBody,
      });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: "invalid_request" });
    }

    const validRes = await app.request(`/admin/tables/${tableId}/active`, {
      method: "PATCH",
      headers: { Origin: ORIGIN, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ active: false }),
    });
    assert.equal(validRes.status, 200);
    const body = (await validRes.json()) as { id: string; active: boolean };
    assert.equal(body.id, tableId);
    assert.equal(body.active, false);
  });

  it("delegates table normalization, token rotation, ETag, and cache invalidation to TableUseCases", async () => {
    const tableId = "00000000-0000-4000-8000-000000000011";
    let storedToken = "T".repeat(43);
    const menuCache = new PublicMenuCache();
    menuCache.set(storedToken, {
      tableId,
      restaurantId: RESTAURANT_ID,
      restaurantName: "Restaurante Piloto",
      tableName: "Mesa 1",
      version: "v1",
      dishes: [],
    });
    let createdName = "";
    const tableRepo: TableRepository = {
      async list() {
        return [];
      },
      async create(restaurantId, name, token) {
        createdName = name;
        storedToken = token;
        return {
          id: tableId,
          restaurantId,
          name,
          token,
          active: true,
          createdAt: new Date("2026-12-27T10:00:00.000Z"),
          updatedAt: new Date("2026-12-27T10:00:00.000Z"),
        };
      },
      async setActive() {
        return null;
      },
      async rotateToken(restaurantId, id, token) {
        if (restaurantId !== RESTAURANT_ID || id !== tableId) return null;
        storedToken = token;
        return {
          id,
          restaurantId,
          name: createdName || "Mesa 1",
          token,
          active: true,
          createdAt: new Date("2026-12-27T10:00:00.000Z"),
          updatedAt: new Date("2026-12-27T10:00:00.000Z"),
        };
      },
      async resolve(token) {
        if (token !== storedToken) return null;
        return {
          tableId,
          restaurantId: RESTAURANT_ID,
          restaurantName: "Restaurante Piloto",
          tableName: "Mesa",
          version: "v2",
          dishes: [],
        };
      },
      async resolveModel() {
        return null;
      },
    };

    const tables = new TableUseCases(tableRepo, menuCache, { read: async () => null });
    const created = await tables.create(RESTAURANT_ID, "  Mes\u0061\u0301 01  ");
    assert.equal(created.name, "Mesá 01");
    assert.match(created.token, /^[A-Za-z0-9_-]{43}$/);

    const resolved = await tables.resolvePublicMenu(created.token);
    assert.ok(resolved);
    assert.ok(menuCache.get(created.token));

    const rotated = await tables.rotateToken(RESTAURANT_ID, tableId);
    assert.ok(rotated);
    assert.notEqual(rotated.token, created.token);
    assert.equal(menuCache.get(created.token), null);
  });

  it("characterizes public GET /dishes JSON shape and current /health/live vs /health/ready routing", async () => {
    const sampleDish: Dish = {
      id: "33333333-3333-4333-8333-000000000001",
      restaurantId: RESTAURANT_ID,
      name: "Bruschetta",
      description: "Pão italiano com tomate.",
      priceCents: 2800,
      category: "entrada",
      coverImageUrl: null,
      active: true,
      publishedModelArtifactId: null,
      publishedModelVersion: null,
      createdAt: new Date("2026-12-27T10:00:00.000Z"),
      updatedAt: new Date("2026-12-27T10:00:00.000Z"),
    };

    const dishRepo: DishRepository = {
      async list(restaurantId, activeOnly, category) {
        if (restaurantId !== RESTAURANT_ID) return [];
        if (activeOnly && !sampleDish.active) return [];
        if (category && category !== sampleDish.category) return [];
        return [sampleDish];
      },
      async findById() {
        return null;
      },
      async create() {
        throw new Error("not implemented");
      },
      async update() {
        return null;
      },
      async deactivate() {
        return "not_found";
      },
    };

    const app = buildTestApp({
      repository: new FakeRepository(),
      dishes: dishRepo,
    });

    const dishesRes = await app.request("/dishes");
    assert.equal(dishesRes.status, 200);
    assert.deepEqual(await dishesRes.json(), [
      {
        id: sampleDish.id,
        name: "Bruschetta",
        description: "Pão italiano com tomate.",
        priceCents: 2800,
        category: "entrada",
        coverImageUrl: null,
        active: true,
        publishedModelArtifactId: null,
        publishedModelVersion: null,
        createdAt: "2026-12-27T10:00:00.000Z",
        updatedAt: "2026-12-27T10:00:00.000Z",
      },
    ]);

    const invalidCategory = await app.request("/dishes?category=invalida");
    assert.equal(invalidCategory.status, 400);
    assert.deepEqual(await invalidCategory.json(), { error: "invalid_request" });

    const liveRes = await app.request("/health/live");
    assert.equal(liveRes.status, 200);
    assert.deepEqual(await liveRes.json(), { status: "ok" });

    const readyRes = await app.request("/health/ready");
    assert.equal(readyRes.status, 200);
    assert.deepEqual(await readyRes.json(), {
      status: "ok",
      checks: { database: "ok", redis: "not_configured" },
    });

    const degradedApp = buildTestApp({
      repository: new FakeRepository(),
      readiness: {
        checkDatabase: async () => {
          throw new Error("db down");
        },
        checkRedis: async () => false,
      },
    });
    const degradedRes = await degradedApp.request("/health/ready");
    assert.equal(degradedRes.status, 503);
    assert.deepEqual(await degradedRes.json(), {
      status: "unavailable",
      checks: { database: "error", redis: "error" },
    });
  });

  it("parses and clamps API config immutably with Zod", () => {
    const authKeyB64 = AUTH_KEY.toString("base64");
    const cfg = parseApiConfig({
      DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
      PILOT_RESTAURANT_ID: RESTAURANT_ID,
      AUTH_ENCRYPTION_KEY: authKeyB64,
      PG_POOL_MAX: "99",
    });
    assert.equal(Object.isFrozen(cfg), true);
    assert.equal(cfg.publicAppOrigin, "http://localhost:5173");
    assert.equal(cfg.poolMax, 20);
    assert.equal(cfg.port, 3000);
    assert.equal(cfg.redisUrl, null);
    assert.equal(cfg.secureCookies, false);

    const minClamped = parseApiConfig({
      DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
      PILOT_RESTAURANT_ID: RESTAURANT_ID,
      AUTH_ENCRYPTION_KEY: authKeyB64,
      PG_POOL_MAX: "1",
      REDIS_URL: "  redis://localhost:6379  ",
      NODE_ENV: "production",
      TRUST_PROXY: "true",
      API_PORT: "4000",
    });
    assert.equal(minClamped.poolMax, 2);
    assert.equal(minClamped.redisUrl, "redis://localhost:6379");
    assert.equal(minClamped.secureCookies, true);
    assert.equal(minClamped.trustProxy, true);
    assert.equal(minClamped.port, 4000);

    assert.throws(() => parseApiConfig({ PILOT_RESTAURANT_ID: RESTAURANT_ID }), /DATABASE_URL/);
    assert.throws(
      () =>
        parseApiConfig({
          DATABASE_URL: "postgresql://localhost/db",
          PILOT_RESTAURANT_ID: RESTAURANT_ID,
          AUTH_ENCRYPTION_KEY: authKeyB64,
          API_PORT: "not-a-port",
        }),
      /API_PORT/,
    );
  });

  it("maps registered domain errors without importing domain modules and redacts logger fields", async () => {
    const infoLines: string[] = [];
    const errorLines: string[] = [];
    const originalInfo = console.info;
    const originalError = console.error;
    console.info = (msg: unknown) => {
      infoLines.push(String(msg));
    };
    console.error = (msg: unknown) => {
      errorLines.push(String(msg));
    };

    try {
      const logger = createJsonLogger();
      logger.info("auth.login_succeeded", {
        userId: "u-1",
        password: "secret-password",
        token: "secret-token",
      });
      assert.deepEqual(JSON.parse(infoLines[0]!), {
        event: "auth.login_succeeded",
        userId: "u-1",
        password: "[REDACTED]",
        token: "[REDACTED]",
      });

      let throwPlainError = false;
      const app = buildTestApp({
        repository: new FakeRepository(),
        logger,
        dishes: {
          async list() {
            if (throwPlainError) {
              throw new TypeError("unexpected internal crash");
            }
            throw new DomainError("dish_conflict", "conflict", { dishId: "d-1" });
          },
          async findById() {
            return null;
          },
          async create() {
            throw new Error("boom");
          },
          async update() {
            return null;
          },
          async deactivate() {
            return "not_found";
          },
        },
      });
      const conflictRes = await app.request("/dishes");
      assert.equal(conflictRes.status, 409);
      assert.deepEqual(await conflictRes.json(), { error: "dish_conflict", dishId: "d-1" });

      throwPlainError = true;
      const unhandledRes = await app.request("/dishes");
      assert.equal(unhandledRes.status, 500);
      assert.deepEqual(await unhandledRes.json(), { error: "internal_error" });
      assert.deepEqual(JSON.parse(errorLines[0]!), {
        event: "api.request_failed",
        errorType: "TypeError",
      });

      assert.throws(() => mergeErrorStatusMaps({ dish_conflict: 409 }, { dish_conflict: 422 }));
    } finally {
      console.info = originalInfo;
      console.error = originalError;
    }
  });

  it("records aggregated public viewer fallback telemetry without leaking tokens, IPs, or user agents and enforces validation & rate limits", async () => {
    const activeToken = "F".repeat(43);
    const inactiveToken = "I".repeat(43);
    const infoLines: string[] = [];
    const originalInfo = console.info;
    console.info = (msg: unknown) => {
      infoLines.push(String(msg));
    };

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
      async resolveModel() {
        return null;
      },
      async resolve(candidate) {
        if (candidate !== activeToken) return null;
        return {
          tableId: "44444444-4444-4444-8444-444444444444",
          restaurantId: RESTAURANT_ID,
          restaurantName: "Restaurante Piloto",
          tableName: "Mesa 07",
          version: "2026-12-28T00:00:00.000Z:v1",
          dishes: [],
        };
      },
    };

    try {
      const app = buildTestApp({
        repository: new FakeRepository(),
        tables: tableRepo,
        logger: createJsonLogger(),
      });

      // Invalid token length or inactive token -> 404 without logging
      const shortTokenRes = await app.request("/public/tables/short-token/viewer-fallback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "offline" }),
      });
      assert.equal(shortTokenRes.status, 404);

      const inactiveRes = await app.request(`/public/tables/${inactiveToken}/viewer-fallback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "offline" }),
      });
      assert.equal(inactiveRes.status, 404);
      assert.equal(infoLines.length, 0);

      // Invalid body shapes, unknown categories, extra fields (.strict()), and oversized payloads -> 400
      for (const badBody of [
        "{",
        JSON.stringify({}),
        JSON.stringify({ category: "sql_error_leak" }),
        JSON.stringify({ category: "offline", restaurantId: "spoofed-tenant" }),
        JSON.stringify({ category: "offline", note: "x".repeat(300) }),
      ]) {
        const badRes = await app.request(`/public/tables/${activeToken}/viewer-fallback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: badBody,
        });
        assert.equal(badRes.status, 400);
        assert.deepEqual(await badRes.json(), { error: "invalid_request" });
      }
      assert.equal(infoLines.length, 0);

      // Valid fallback events increment aggregated counter and never leak token, IP, or User-Agent
      const firstOk = await app.request(`/public/tables/${activeToken}/viewer-fallback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "SensitiveMobileUA/18.0",
          "X-Forwarded-For": "203.0.113.42",
        },
        body: JSON.stringify({ category: "out_of_memory" }),
      });
      assert.equal(firstOk.status, 204);
      assert.equal(firstOk.headers.get("cache-control"), "no-store");

      const secondOk = await app.request(`/public/tables/${activeToken}/viewer-fallback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "SensitiveMobileUA/18.0",
          "X-Forwarded-For": "203.0.113.42",
        },
        body: JSON.stringify({ category: "out_of_memory" }),
      });
      assert.equal(secondOk.status, 204);
      assert.equal(infoLines.length, 2);

      const firstLogRaw = infoLines[0] ?? "";
      const secondLogRaw = infoLines[1] ?? "";
      assert.equal(firstLogRaw.includes(activeToken), false);
      assert.equal(firstLogRaw.includes("203.0.113.42"), false);
      assert.equal(firstLogRaw.includes("SensitiveMobileUA"), false);
      assert.deepEqual(JSON.parse(firstLogRaw), {
        event: "public_menu.viewer_fallback",
        restaurantId: RESTAURANT_ID,
        category: "out_of_memory",
        count: 1,
      });
      assert.deepEqual(JSON.parse(secondLogRaw), {
        event: "public_menu.viewer_fallback",
        restaurantId: RESTAURANT_ID,
        category: "out_of_memory",
        count: 2,
      });

      // Rate limit kicks in after 30 schema-valid requests per minute from the same client (1 inactive + 2 above + 27 below = 30)
      for (let i = 3; i < 30; i += 1) {
        const res = await app.request(`/public/tables/${activeToken}/viewer-fallback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ category: "offline" }),
        });
        assert.equal(res.status, 204);
      }
      const limitedRes = await app.request(`/public/tables/${activeToken}/viewer-fallback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "offline" }),
      });
      assert.equal(limitedRes.status, 429);
      assert.equal(limitedRes.headers.get("retry-after"), "60");
      assert.deepEqual(await limitedRes.json(), { error: "try_again_later" });
    } finally {
      console.info = originalInfo;
    }
  });

  it("stores versioned public-menu events idempotently and exports restaurant-scoped aggregates", async () => {
    const activeToken = "A".repeat(43);
    const tableId = "44444444-4444-4444-8444-444444444444";
    const dishId = "33333333-3333-4333-8333-333333333333";
    const events: PublicMenuAnalyticsEventInput[] = [];
    const contexts: PublicMenuAnalyticsContext[] = [];
    const seen = new Set<string>();
    let aggregatedRestaurantId = "";
    const analyticsRepository: PublicMenuAnalyticsRepository = {
      async record(context, event) {
        contexts.push(context);
        if (seen.has(`${context.tableId}:${event.eventId}`)) return false;
        seen.add(`${context.tableId}:${event.eventId}`);
        events.push(event);
        return true;
      },
      async aggregate(restaurantId) {
        aggregatedRestaurantId = restaurantId;
        const rows: PublicMenuAnalyticsRow[] = [
          {
            day: "2026-12-28",
            tableId,
            dishId,
            eventName: "dish_viewed",
            fallbackCategory: null,
            count: 2,
          },
        ];
        return rows;
      },
      async deleteExpired() {
        return 0;
      },
    };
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
        if (candidate !== activeToken) return null;
        return {
          tableId,
          restaurantId: RESTAURANT_ID,
          restaurantName: "Restaurante Piloto",
          tableName: "Mesa 07",
          version: "2026-12-28T00:00:00.000Z:v1",
          dishes: [
            {
              id: dishId,
              name: "Prato",
              description: "",
              priceCents: 1000,
              category: "prato_principal",
              coverImageUrl: null,
              publishedModel: null,
            },
          ],
        };
      },
      async resolveModel() {
        return null;
      },
    };
    const auth = new FakeRepository();
    const app = buildTestApp({
      repository: auth,
      tables: tableRepo,
      publicMenuAnalytics: analyticsRepository,
    });
    const event = {
      schemaVersion: 1,
      eventId: "55555555-5555-4555-8555-555555555555",
      eventName: "menu_opened",
    } as const;

    const invalidSchema = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...event, restaurantId: "attacker-choice" }),
    });
    assert.equal(invalidSchema.status, 400);
    const oversizedEvent = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "x".repeat(513),
    });
    assert.equal(oversizedEvent.status, 400);
    const unavailableMenu = await app.request(`/public/tables/${"B".repeat(43)}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
    assert.equal(unavailableMenu.status, 404);

    const first = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "PrivateDevice/1" },
      body: JSON.stringify(event),
    });
    assert.equal(first.status, 201);
    assert.equal(first.headers.get("cache-control"), "no-store");

    const retry = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
    assert.equal(retry.status, 204);

    const viewed = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemaVersion: 1,
        eventId: "66666666-6666-4666-8666-666666666666",
        eventName: "dish_viewed",
        dishId,
      }),
    });
    assert.equal(viewed.status, 201);

    const unknownDish = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemaVersion: 1,
        eventId: "77777777-7777-4777-8777-777777777777",
        eventName: "dish_viewed",
        dishId: "88888888-8888-4888-8888-888888888888",
      }),
    });
    assert.equal(unknownDish.status, 400);
    assert.equal(events.length, 2);
    assert.equal(contexts[0]?.tableId, tableId);
    assert.equal(contexts[0]?.restaurantId, RESTAURANT_ID);
    assert.deepEqual(contexts[0]?.dishIds, [dishId]);

    for (let index = 0; index < 116; index += 1) {
      const response = await app.request(`/public/tables/${activeToken}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schemaVersion: 1,
          eventId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          eventName: "menu_opened",
        }),
      });
      assert.equal(response.status, 201);
    }
    const rateLimited = await app.request(`/public/tables/${activeToken}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schemaVersion: 1,
        eventId: "99999999-9999-4999-8999-999999999999",
        eventName: "menu_opened",
      }),
    });
    assert.equal(rateLimited.status, 429);

    const anonymousExport = await app.request(
      "/admin/analytics/public-menu.csv?from=2026-12-01&to=2026-12-28",
    );
    assert.equal(anonymousExport.status, 401);
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: loginBody("owner@example.test", "correct horse battery staple"),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const invalidExportRange = await app.request(
      "/admin/analytics/public-menu.csv?from=2026-02-31&to=2026-12-28",
      { headers: { Cookie: cookie } },
    );
    assert.equal(invalidExportRange.status, 400);
    const tooWideExportRange = await app.request(
      "/admin/analytics/public-menu.csv?from=2026-01-01&to=2026-12-28",
      { headers: { Cookie: cookie } },
    );
    assert.equal(tooWideExportRange.status, 400);
    const csv = await app.request(
      "/admin/analytics/public-menu.csv?from=2026-12-01&to=2026-12-28",
      { headers: { Cookie: cookie } },
    );
    assert.equal(csv.status, 200);
    assert.equal(aggregatedRestaurantId, RESTAURANT_ID);
    const csvText = await csv.text();
    assert.match(csvText, /day,table_id,dish_id,event_name,fallback_category,count/);
    assert.match(csvText, /2026-12-28,44444444-4444-4444-8444-444444444444/);
  });
});
