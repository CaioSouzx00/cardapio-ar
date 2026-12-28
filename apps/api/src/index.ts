import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { encryptionKeyFromEnv } from "./application/totp.js";
import { BullmqOutboxDispatcher } from "./infrastructure/bullmq-outbox-dispatcher.js";
import { LocalModelStorage } from "./infrastructure/local-model-storage.js";
import { LocalPhotoStorage } from "./infrastructure/local-photo-storage.js";
import { PostgresAuthRepository } from "./infrastructure/postgres-auth-repository.js";
import { PostgresCaptureRepository } from "./infrastructure/postgres-capture-repository.js";
import { PostgresDishRepository } from "./infrastructure/postgres-dish-repository.js";
import { PostgresModelPublicationRepository } from "./infrastructure/postgres-model-publication-repository.js";
import { PostgresTableRepository } from "./infrastructure/postgres-table-repository.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const databaseUrl = process.env.DATABASE_URL;
const publicAppOrigin = process.env.PUBLIC_APP_ORIGIN ?? "http://localhost:5173";
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const poolMax = Math.max(2, Math.min(20, Number(process.env.PG_POOL_MAX ?? 8) || 8));
const pool = new Pool({
  connectionString: databaseUrl,
  max: poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "cardapio-api",
});
const repository = new PostgresAuthRepository(pool);
const dishRepository = new PostgresDishRepository(pool);
const tableRepository = new PostgresTableRepository(pool);
const captureRepository = new PostgresCaptureRepository(pool);
const modelPublicationRepository = new PostgresModelPublicationRepository(pool);
const repoRootDir = fileURLToPath(new URL("../../..", import.meta.url));
const captureStorageDir = process.env.CAPTURE_STORAGE_DIR?.trim()
  ? path.resolve(repoRootDir, process.env.CAPTURE_STORAGE_DIR.trim())
  : fileURLToPath(new URL("../storage/captures", import.meta.url));
const modelStorageDir = process.env.MODEL_STORAGE_DIR?.trim()
  ? path.resolve(repoRootDir, process.env.MODEL_STORAGE_DIR.trim())
  : fileURLToPath(new URL("../storage/models", import.meta.url));
const photoStorage = new LocalPhotoStorage(captureStorageDir);
const modelStorage = new LocalModelStorage(modelStorageDir);
const redisUrl = process.env.REDIS_URL?.trim();
const outboxDispatcher = redisUrl ? new BullmqOutboxDispatcher(pool, redisUrl) : undefined;
const publicRestaurantId = process.env.PILOT_RESTAURANT_ID;
if (!publicRestaurantId) throw new Error("PILOT_RESTAURANT_ID is required");
const app = createApp(
  repository,
  {
    publicAppOrigin,
    publicRestaurantId,
    secureCookies: process.env.NODE_ENV === "production",
    authEncryptionKey: encryptionKeyFromEnv(process.env.AUTH_ENCRYPTION_KEY),
    trustProxy: process.env.TRUST_PROXY === "true",
  },
  dishRepository,
  tableRepository,
  {
    captureRepository,
    photoStorage,
    modelStorage,
    modelPublicationRepository,
    ...(outboxDispatcher ? { outboxDispatcher } : {}),
  },
);

app.get("/health/ready", async (c) => {
  let databaseOk = false;
  try {
    await pool.query("SELECT 1");
    databaseOk = true;
  } catch {
    databaseOk = false;
  }

  const redisStatus = outboxDispatcher
    ? (await outboxDispatcher.ping())
      ? "ok"
      : "error"
    : "not_configured";

  const ready = databaseOk && redisStatus !== "error";
  return c.json(
    {
      status: ready ? "ok" : "unavailable",
      checks: {
        database: databaseOk ? "ok" : "error",
        redis: redisStatus,
      },
    },
    ready ? 200 : 503,
  );
});

const port = Number(process.env.API_PORT ?? 3000);
const server = serve({ fetch: app.fetch, port }, (info) =>
  console.log(`API listening on port ${info.port}`),
);
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
}

async function shutdown() {
  server.close();
  await outboxDispatcher?.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
}

process.once("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
