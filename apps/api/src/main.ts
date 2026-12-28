import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { BullmqOutboxDispatcher } from "./modules/captures/infrastructure/bullmq-outbox-dispatcher.js";
import { LocalModelStorage } from "./modules/captures/infrastructure/local-model-storage.js";
import { LocalPhotoStorage } from "./modules/captures/infrastructure/local-photo-storage.js";
import { PostgresAuthRepository } from "./modules/auth/infrastructure/postgres-auth-repository.js";
import { PostgresCaptureReadRepository } from "./modules/captures/infrastructure/postgres-capture-read-repository.js";
import { PostgresCaptureWriteRepository } from "./modules/captures/infrastructure/postgres-capture-write-repository.js";
import { PostgresDishRepository } from "./modules/dishes/infrastructure/postgres-dish-repository.js";
import { PostgresModelPublicationRepository } from "./modules/models/infrastructure/postgres-model-publication-repository.js";
import { PostgresTableRepository } from "./modules/tables/infrastructure/postgres-table-repository.js";
import { PostgresPublicMenuAnalyticsRepository } from "./modules/analytics/infrastructure/postgres-public-menu-analytics-repository.js";
import { PublicMenuCache } from "./shared/cache/public-menu-cache.js";
import { createJsonLogger } from "./shared/logging/logger.js";
import { startApiTelemetry } from "./shared/telemetry.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const config = loadApiConfig();
const telemetry = startApiTelemetry(config.telemetryEndpoint);
const logger = createJsonLogger();

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "cardapio-api",
});
const publicMenuAnalyticsRepository = new PostgresPublicMenuAnalyticsRepository(pool);

const outboxDispatcher = config.redisUrl
  ? new BullmqOutboxDispatcher(pool, config.redisUrl, logger)
  : null;

const app = createApp({
  config: {
    publicAppOrigin: config.publicAppOrigin,
    publicRestaurantId: config.publicRestaurantId,
    secureCookies: config.secureCookies,
    authEncryptionKey: config.authEncryptionKey,
    trustProxy: config.trustProxy,
  },
  repositories: {
    auth: new PostgresAuthRepository(pool),
    dishes: new PostgresDishRepository(pool),
    tables: new PostgresTableRepository(pool),
    captureRead: new PostgresCaptureReadRepository(pool),
    captureWrite: new PostgresCaptureWriteRepository(pool),
    modelPublication: new PostgresModelPublicationRepository(pool),
    publicMenuAnalytics: publicMenuAnalyticsRepository,
  },
  storage: {
    photos: new LocalPhotoStorage(config.captureStorageDir),
    models: new LocalModelStorage(config.modelStorageDir),
  },
  publicMenuCache: new PublicMenuCache(),
  outboxDispatcher,
  readiness: {
    checkDatabase: async () => {
      await pool.query("SELECT 1");
      return true;
    },
    checkRedis: outboxDispatcher ? () => outboxDispatcher.ping() : null,
  },
  logger,
});

const analyticsRetentionTimer = setInterval(
  () => {
    void publicMenuAnalyticsRepository.deleteExpired().catch(() => {
      logger.error("public_menu.analytics_retention_failed");
    });
  },
  24 * 60 * 60 * 1000,
);
analyticsRetentionTimer.unref();
void publicMenuAnalyticsRepository.deleteExpired().catch(() => {
  logger.error("public_menu.analytics_retention_failed");
});

const server = serve({ fetch: app.fetch, port: config.port }, (info) =>
  console.log(`API listening on port ${info.port}`),
);
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
}

async function shutdown() {
  clearInterval(analyticsRetentionTimer);
  server.close();
  await outboxDispatcher?.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  await telemetry.shutdown().catch(() => undefined);
}

process.once("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
