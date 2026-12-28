import { z } from "@cardapio/contracts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encryptionKeyFromEnv } from "./modules/auth/application/totp.js";

const DEFAULT_PUBLIC_APP_ORIGIN = "http://localhost:5173";

const apiEnvSchema = z.object({
  DATABASE_URL: z
    .string({ required_error: "DATABASE_URL is required" })
    .min(1, "DATABASE_URL is required"),
  PILOT_RESTAURANT_ID: z
    .string({ required_error: "PILOT_RESTAURANT_ID is required" })
    .min(1, "PILOT_RESTAURANT_ID is required"),
  AUTH_ENCRYPTION_KEY: z.string().optional(),
  PUBLIC_APP_ORIGIN: z.string().optional(),
  PG_POOL_MAX: z.string().optional(),
  CAPTURE_STORAGE_DIR: z.string().optional(),
  MODEL_STORAGE_DIR: z.string().optional(),
  REDIS_URL: z.string().optional(),
  NODE_ENV: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  API_PORT: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
});

export type AppConfig = Readonly<{
  databaseUrl: string;
  publicAppOrigin: string;
  poolMax: number;
  captureStorageDir: string;
  modelStorageDir: string;
  redisUrl: string | null;
  publicRestaurantId: string;
  secureCookies: boolean;
  authEncryptionKey: Buffer;
  trustProxy: boolean;
  port: number;
  telemetryEndpoint: string;
}>;

export function parseApiConfig(
  env: Record<string, string | undefined>,
  paths?: {
    repoRootDir?: string;
    moduleUrl?: URL;
  },
): AppConfig {
  const parsed = apiEnvSchema.safeParse(env);
  if (!parsed.success) {
    const firstMessage = parsed.error.issues[0]?.message ?? "Invalid API configuration";
    throw new Error(firstMessage);
  }

  const raw = parsed.data;
  const moduleUrl = paths?.moduleUrl ?? new URL(import.meta.url);
  const repoRootDir = paths?.repoRootDir ?? fileURLToPath(new URL("../../..", moduleUrl));

  const captureStorageDir = raw.CAPTURE_STORAGE_DIR?.trim()
    ? path.resolve(repoRootDir, raw.CAPTURE_STORAGE_DIR.trim())
    : fileURLToPath(new URL("../storage/captures", moduleUrl));

  const modelStorageDir = raw.MODEL_STORAGE_DIR?.trim()
    ? path.resolve(repoRootDir, raw.MODEL_STORAGE_DIR.trim())
    : fileURLToPath(new URL("../storage/models", moduleUrl));

  const portCandidate = Number(raw.API_PORT ?? 3000);
  if (!Number.isFinite(portCandidate) || portCandidate < 0 || portCandidate > 65_535) {
    throw new Error("API_PORT must be a valid TCP port between 0 and 65535");
  }

  const redisTrimmed = raw.REDIS_URL?.trim();

  return Object.freeze({
    databaseUrl: raw.DATABASE_URL,
    publicAppOrigin: raw.PUBLIC_APP_ORIGIN ?? DEFAULT_PUBLIC_APP_ORIGIN,
    poolMax: Math.max(2, Math.min(20, Number(raw.PG_POOL_MAX ?? 8) || 8)),
    captureStorageDir,
    modelStorageDir,
    redisUrl: redisTrimmed ? redisTrimmed : null,
    publicRestaurantId: raw.PILOT_RESTAURANT_ID,
    secureCookies: raw.NODE_ENV === "production",
    authEncryptionKey: encryptionKeyFromEnv(raw.AUTH_ENCRYPTION_KEY),
    trustProxy: raw.TRUST_PROXY === "true",
    port: portCandidate,
    telemetryEndpoint: raw.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318",
  });
}

export function loadApiConfig(): AppConfig {
  return parseApiConfig(process.env);
}
