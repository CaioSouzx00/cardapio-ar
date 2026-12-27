import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { LocalPhotoStorage } from "./infrastructure/local-photo-storage.js";
import { PostgresAuthRepository } from "./infrastructure/postgres-auth-repository.js";
import { PostgresCaptureRepository } from "./infrastructure/postgres-capture-repository.js";
import { PostgresDishRepository } from "./infrastructure/postgres-dish-repository.js";
import { PostgresTableRepository } from "./infrastructure/postgres-table-repository.js";
import { encryptionKeyFromEnv } from "./application/totp.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const databaseUrl = process.env.DATABASE_URL;
const publicAppOrigin = process.env.PUBLIC_APP_ORIGIN ?? "http://localhost:5173";
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl, max: 10, application_name: "cardapio-api" });
const repository = new PostgresAuthRepository(pool);
const dishRepository = new PostgresDishRepository(pool);
const tableRepository = new PostgresTableRepository(pool);
const captureRepository = new PostgresCaptureRepository(pool);
const repoRootDir = fileURLToPath(new URL("../../..", import.meta.url));
const captureStorageDir = process.env.CAPTURE_STORAGE_DIR?.trim()
  ? path.resolve(repoRootDir, process.env.CAPTURE_STORAGE_DIR.trim())
  : fileURLToPath(new URL("../storage/captures", import.meta.url));
const photoStorage = new LocalPhotoStorage(captureStorageDir);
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
  { captureRepository, photoStorage },
);

app.get("/health/ready", async (c) => {
  try {
    await pool.query("SELECT 1");
    return c.json({ status: "ok", checks: { database: "ok" } });
  } catch {
    return c.json({ status: "unavailable", checks: { database: "error" } }, 503);
  }
});

const port = Number(process.env.API_PORT ?? 3000);
serve({ fetch: app.fetch, port }, (info) => console.log(`API listening on port ${info.port}`));
