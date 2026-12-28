import { compress } from "hono/compress";
import { Hono } from "hono";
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
import type { PublicMenuCache } from "./infrastructure/public-menu-cache.js";
import { resolveSessionCookieName } from "./modules/auth/application/session-policy.js";
import { createRequireSession } from "./modules/auth/http/require-session.js";
import { createHealthRoutes, type ReadinessChecks } from "./modules/health/http.js";
import { createAuthRoutes } from "./presentation/auth-routes.js";
import { CAPTURE_ERROR_STATUS, createCaptureRoutes } from "./presentation/capture-routes.js";
import {
  createDishRoutes,
  createPublicDishRoutes,
  DISH_ERROR_STATUS,
} from "./presentation/dish-routes.js";
import { requireSameOriginNoStore } from "./presentation/http-guards.js";
import { createModelRoutes, MODEL_PUBLICATION_ERROR_STATUS } from "./presentation/model-routes.js";
import { createTableRoutes } from "./presentation/table-routes.js";
import type { AppEnvironment } from "./shared/http/app-environment.js";
import { createApiErrorHandler, mergeErrorStatusMaps } from "./shared/http/error-mapper.js";
import type { Logger } from "./shared/logging/logger.js";

export type AppDependencies = {
  config: {
    publicAppOrigin: string;
    publicRestaurantId: string;
    secureCookies: boolean;
    authEncryptionKey: Buffer;
    trustProxy: boolean;
  };
  repositories: {
    auth: AuthRepository;
    dishes: DishRepository;
    tables: TableRepository;
    captures: CaptureRepository;
    modelPublication: ModelPublicationRepository;
  };
  storage: {
    photos: PhotoStorage;
    models: ModelArtifactStorage;
  };
  publicMenuCache: PublicMenuCache;
  outboxDispatcher: CaptureOutboxDispatcher | null;
  readiness: ReadinessChecks;
  logger: Logger;
};

export function createApp(deps: AppDependencies) {
  const app = new Hono<AppEnvironment>();
  const sessionCookieName = resolveSessionCookieName(deps.config.secureCookies);

  app.onError(
    createApiErrorHandler(
      mergeErrorStatusMaps(DISH_ERROR_STATUS, CAPTURE_ERROR_STATUS, MODEL_PUBLICATION_ERROR_STATUS),
      deps.logger,
    ),
  );
  app.use("*", compress());

  const originGuard = requireSameOriginNoStore(deps.config.publicAppOrigin);
  app.use("/auth/*", originGuard);
  app.use("/admin/*", originGuard);

  const requireSession = createRequireSession({
    repository: deps.repositories.auth,
    sessionCookieName,
    secureCookies: deps.config.secureCookies,
  });

  const dishes = new DishUseCases(deps.repositories.dishes, deps.publicMenuCache);
  const captures = new CaptureUseCases(
    deps.repositories.captures,
    deps.storage.photos,
    deps.outboxDispatcher,
    deps.storage.models,
    deps.logger,
  );
  const modelPublication = new ModelPublicationUseCases(
    deps.repositories.modelPublication,
    deps.storage.models,
    deps.publicMenuCache,
    deps.outboxDispatcher,
    deps.logger,
  );

  const healthRoutes = createHealthRoutes(deps.readiness);
  const publicDishRoutes = createPublicDishRoutes(dishes, deps.config.publicRestaurantId);
  const authRoutes = createAuthRoutes(
    deps.repositories.auth,
    {
      sessionCookieName,
      secureCookies: deps.config.secureCookies,
      authEncryptionKey: deps.config.authEncryptionKey,
      trustProxy: deps.config.trustProxy,
    },
    requireSession,
    deps.logger,
  );
  const tableRoutes = createTableRoutes(
    deps.repositories.tables,
    deps.config.publicAppOrigin,
    requireSession,
    {
      menuCache: deps.publicMenuCache,
      modelStorage: deps.storage.models,
    },
  );
  const dishRoutes = createDishRoutes(dishes, requireSession);
  const captureRoutes = createCaptureRoutes(captures, requireSession, deps.logger);
  const modelRoutes = createModelRoutes(modelPublication, requireSession);

  return app
    .route("/", healthRoutes)
    .route("/", publicDishRoutes)
    .route("/", authRoutes)
    .route("/", tableRoutes)
    .route("/", modelRoutes)
    .route("/", captureRoutes)
    .route("/", dishRoutes);
}
