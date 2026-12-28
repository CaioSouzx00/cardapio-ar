import { compress } from "hono/compress";
import { Hono } from "hono";
import type { AuthRepository } from "./modules/auth/domain/auth.js";
import type {
  CaptureOutboxDispatcher,
  CaptureReadRepository,
  CaptureWriteRepository,
  ModelArtifactStorage,
  PhotoStorage,
} from "./modules/captures/domain/capture.js";
import type { DishRepository } from "./modules/dishes/domain/dish.js";
import type { ModelPublicationRepository } from "./modules/models/domain/model-publication.js";
import type { TableRepository } from "./modules/tables/domain/table.js";
import { CaptureReadUseCases } from "./modules/captures/application/capture-read-use-cases.js";
import { CaptureUseCases } from "./modules/captures/application/captures.js";
import { DishUseCases } from "./modules/dishes/application/dishes.js";
import { ModelPublicationUseCases } from "./modules/models/application/model-publication.js";
import { TableUseCases } from "./modules/tables/application/tables.js";
import type { PublicMenuCache } from "./shared/cache/public-menu-cache.js";
import { resolveSessionCookieName } from "./modules/auth/application/session-policy.js";
import { createRequireSession } from "./modules/auth/http/require-session.js";
import { createHealthRoutes, type ReadinessChecks } from "./modules/health/http.js";
import { createAuthRoutes } from "./modules/auth/http/auth-routes.js";
import {
  CAPTURE_ERROR_STATUS,
  createCaptureRoutes,
} from "./modules/captures/http/capture-routes.js";
import {
  createDishRoutes,
  createPublicDishRoutes,
  DISH_ERROR_STATUS,
} from "./modules/dishes/http/dish-routes.js";
import { requireSameOriginNoStore } from "./shared/http/http-guards.js";
import {
  createModelRoutes,
  MODEL_PUBLICATION_ERROR_STATUS,
} from "./modules/models/http/model-routes.js";
import { createTableRoutes } from "./modules/tables/http/table-routes.js";
import type { AppEnvironment } from "./shared/http/app-environment.js";
import { createApiErrorHandler, mergeErrorStatusMaps } from "./shared/http/error-mapper.js";
import type { Logger } from "./shared/logging/logger.js";
import { createRequestTelemetry } from "./shared/http/request-telemetry.js";
import type { PublicMenuAnalyticsRepository } from "./modules/analytics/domain/public-menu-analytics.js";
import { PublicMenuAnalyticsUseCases } from "./modules/analytics/application/public-menu-analytics.js";
import { createPublicMenuAnalyticsRoutes } from "./modules/analytics/http/public-menu-analytics-routes.js";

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
    captureRead: CaptureReadRepository;
    captureWrite: CaptureWriteRepository;
    modelPublication: ModelPublicationRepository;
    publicMenuAnalytics: PublicMenuAnalyticsRepository;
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
  app.use("*", createRequestTelemetry());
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
  const tables = new TableUseCases(
    deps.repositories.tables,
    deps.publicMenuCache,
    deps.storage.models,
    deps.logger,
  );
  const captureRead = new CaptureReadUseCases(
    deps.repositories.captureRead,
    deps.storage.photos,
    deps.storage.models,
  );
  const captureWrite = new CaptureUseCases(
    deps.repositories.captureRead,
    deps.repositories.captureWrite,
    deps.storage.photos,
    deps.outboxDispatcher,
    deps.logger,
  );
  const modelPublication = new ModelPublicationUseCases(
    deps.repositories.modelPublication,
    deps.storage.models,
    deps.publicMenuCache,
    deps.outboxDispatcher,
    deps.logger,
  );
  const publicMenuAnalytics = new PublicMenuAnalyticsUseCases(
    deps.repositories.publicMenuAnalytics,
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
  const tableRoutes = createTableRoutes(tables, deps.config.publicAppOrigin, requireSession, {
    trustProxy: deps.config.trustProxy,
  });
  const dishRoutes = createDishRoutes(dishes, requireSession);
  const captureRoutes = createCaptureRoutes(captureRead, captureWrite, requireSession, deps.logger);
  const modelRoutes = createModelRoutes(modelPublication, requireSession);
  const publicMenuAnalyticsRoutes = createPublicMenuAnalyticsRoutes(
    publicMenuAnalytics,
    (token) => tables.resolvePublicAnalyticsContext(token),
    requireSession,
  );

  return app
    .route("/", healthRoutes)
    .route("/", publicDishRoutes)
    .route("/", authRoutes)
    .route("/", tableRoutes)
    .route("/", modelRoutes)
    .route("/", publicMenuAnalyticsRoutes)
    .route("/", captureRoutes)
    .route("/", dishRoutes);
}
