import { compress } from "hono/compress";
import { deleteCookie, getCookie } from "hono/cookie";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { dishListQuerySchema } from "@cardapio/contracts";
import type { AuthRepository } from "./domain/auth.js";
import type {
  CaptureOutboxDispatcher,
  CaptureRepository,
  ModelArtifactStorage,
  PhotoStorage,
} from "./domain/capture.js";
import type { DishRepository } from "./domain/dish.js";
import type { ModelPublicationRepository } from "./domain/model-publication.js";
import type { TableRepository } from "./domain/table.js";
import { CaptureUseCases } from "./application/captures.js";
import { DishUseCases } from "./application/dishes.js";
import { ModelPublicationUseCases } from "./application/model-publication.js";
import { PublicMenuCache } from "./infrastructure/public-menu-cache.js";
import { createAuthRoutes, tokenDigest } from "./presentation/auth-routes.js";
import { createCaptureRoutes } from "./presentation/capture-routes.js";
import { createDishRoutes, toDishDto } from "./presentation/dish-routes.js";
import {
  mapApiErrorToResponse,
  requireSameOriginNoStore,
  type AppEnvironment,
} from "./presentation/http-guards.js";
import { createModelRoutes } from "./presentation/model-routes.js";
import { createTableRoutes } from "./presentation/table-routes.js";

const SESSION_IDLE_MS = 30 * 60 * 1000;

type Dependencies = {
  publicAppOrigin: string;
  publicRestaurantId?: string;
  secureCookies: boolean;
  authEncryptionKey: Buffer;
  trustProxy: boolean;
};

type CaptureDependencies = {
  captureRepository: CaptureRepository;
  photoStorage: PhotoStorage;
  outboxDispatcher?: CaptureOutboxDispatcher;
  modelStorage?: ModelArtifactStorage;
  modelPublicationRepository?: ModelPublicationRepository;
  publicMenuCache?: PublicMenuCache;
};

export function createApp(
  repository: AuthRepository,
  dependencies: Dependencies,
  dishRepository?: DishRepository,
  tableRepository?: TableRepository,
  captureDependencies?: CaptureDependencies,
) {
  const app = new Hono<AppEnvironment>();
  const sessionCookieName = dependencies.secureCookies
    ? "__Host-cardapio_session"
    : "cardapio_session";

  app.onError(mapApiErrorToResponse);
  app.use("*", compress());

  const originGuard = requireSameOriginNoStore(dependencies.publicAppOrigin);
  app.use("/auth/*", originGuard);
  app.use("/admin/*", originGuard);

  const requireSession: MiddlewareHandler<AppEnvironment> = async (c, next) => {
    const token = getCookie(c, sessionCookieName);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const now = new Date();
    const session = await repository.findAndRenewSession(
      tokenDigest(token),
      now,
      new Date(now.getTime() + SESSION_IDLE_MS),
    );
    if (!session) {
      deleteCookie(c, sessionCookieName, {
        path: "/",
        secure: dependencies.secureCookies,
        sameSite: "Lax",
      });
      return c.json({ error: "session_expired" }, 401);
    }
    c.set("session", session);
    await next();
  };

  const publicMenuCache = captureDependencies?.publicMenuCache ?? new PublicMenuCache();
  const dishes = dishRepository ? new DishUseCases(dishRepository, publicMenuCache) : null;
  const captures = captureDependencies
    ? new CaptureUseCases(
        captureDependencies.captureRepository,
        captureDependencies.photoStorage,
        captureDependencies.outboxDispatcher,
        captureDependencies.modelStorage,
      )
    : null;
  const modelPublication = captureDependencies?.modelPublicationRepository
    ? new ModelPublicationUseCases(
        captureDependencies.modelPublicationRepository,
        captureDependencies.modelStorage,
        publicMenuCache,
        captureDependencies.outboxDispatcher,
      )
    : null;

  const publicRoutes = app.get("/dishes", async (c) => {
    if (!dishes || !dependencies.publicRestaurantId) return c.json({ error: "not_found" }, 404);
    const parsed = dishListQuerySchema.safeParse({ category: c.req.query("category") });
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const result = await dishes.list(dependencies.publicRestaurantId, true, parsed.data.category);
    return c.json(result.map(toDishDto));
  });

  const authRoutes = createAuthRoutes(
    repository,
    {
      sessionCookieName,
      secureCookies: dependencies.secureCookies,
      authEncryptionKey: dependencies.authEncryptionKey,
      trustProxy: dependencies.trustProxy,
    },
    requireSession,
  );
  const tableRoutes = createTableRoutes(
    tableRepository,
    dependencies.publicAppOrigin,
    requireSession,
    {
      menuCache: publicMenuCache,
      ...(captureDependencies?.modelStorage
        ? { modelStorage: captureDependencies.modelStorage }
        : {}),
    },
  );
  const dishRoutes = createDishRoutes(dishes, requireSession);
  const captureRoutes = createCaptureRoutes(captures, requireSession);
  const modelRoutes = createModelRoutes(modelPublication, requireSession);

  const adminRoutes = app
    .route("/", authRoutes)
    .route("/", tableRoutes)
    .route("/", modelRoutes)
    .route("/", captureRoutes)
    .route("/", dishRoutes);

  void publicRoutes;
  return adminRoutes;
}

export type ApiType = ReturnType<typeof createApp>;
