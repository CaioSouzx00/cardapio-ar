import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODEL_HARD_MAX_BYTE_SIZE,
  MODEL_TARGET_MAX_BYTE_SIZE,
  photogrammetryEngineIdSchema,
  z,
  type PhotogrammetryEngineId,
} from "@cardapio/contracts";

function boundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max?: number,
): number {
  const parsed = Number(raw ?? fallback);
  const effective = Number.isFinite(parsed) && parsed !== 0 ? parsed : fallback;
  const clampedLow = Math.max(min, effective);
  return max !== undefined ? Math.min(max, clampedLow) : clampedLow;
}

function boundedPollInt(raw: string | undefined, fallback: number, min: number): number {
  const parsed = Number(raw ?? fallback);
  return Math.max(min, Number.isFinite(parsed) ? parsed : fallback);
}

const workerEnvSchema = z.object({
  DATABASE_URL: z.string().trim().min(1, "DATABASE_URL is required"),
  REDIS_URL: z.string().trim().min(1, "REDIS_URL is required"),
  CAPTURE_STORAGE_DIR: z.string().trim().min(1, "CAPTURE_STORAGE_DIR is required"),
  MODEL_STORAGE_DIR: z.string().trim().min(1, "MODEL_STORAGE_DIR is required"),
  PHOTOGRAMMETRY_MODULE_ROOT: z.string().trim().min(1, "PHOTOGRAMMETRY_MODULE_ROOT is required"),
  PHOTOGRAMMETRY_PYTHON_BIN: z.string().optional(),
  PHOTOGRAMMETRY_WORK_DIR: z.string().optional(),
  PHOTOGRAMMETRY_ENGINE: z.string().optional(),
  PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE: z.string().optional(),
  PHOTOGRAMMETRY_TARGET_MAX_BYTES: z.string().optional(),
  PHOTOGRAMMETRY_HARD_MAX_BYTES: z.string().optional(),
  PHOTOGRAMMETRY_TARGET_TRIANGLES: z.string().optional(),
  PHOTOGRAMMETRY_MAX_TEXTURE_PX: z.string().optional(),
  PHOTOGRAMMETRY_MAX_MEMORY_MB: z.string().optional(),
  PHOTOGRAMMETRY_MAX_CPU_THREADS: z.string().optional(),
  PHOTOGRAMMETRY_ENABLE_KTX2: z.string().optional(),
  PHOTOGRAMMETRY_ENABLE_MESHOPT: z.string().optional(),
  WORKER_OUTBOX_POLL_MS: z.string().optional(),
  WORKER_HEARTBEAT_MS: z.string().optional(),
  WORKER_STALE_MS: z.string().optional(),
  WORKER_JOB_TIMEOUT_MS: z.string().optional(),
  WORKER_SIMULATED_STAGE_MS: z.string().optional(),
  WORKER_PG_POOL_MAX: z.string().optional(),
  WORKER_PROCESSOR_MODE: z.string().optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
});

export type WorkerConfig = Readonly<{
  databaseUrl: string;
  redisUrl: string;
  repoRootDir: string;
  workerPackageRoot: string;
  captureStorageDir: string;
  modelStorageDir: string;
  pythonModuleRoot: string;
  pythonExecutable: string;
  tempWorkRoot: string | null;
  outboxBasePollMs: number;
  outboxIdlePollMs: number;
  heartbeatIntervalMs: number;
  staleAfterMs: number;
  jobTimeoutMs: number;
  simulatedStageMs: number;
  workerPoolMax: number;
  telemetryEndpoint: string;
  processorMode: string;
  allowTestFixture: boolean;
  childBaseEnv: Readonly<Record<string, string>>;
  pipelineConfig: Readonly<{
    engine: PhotogrammetryEngineId;
    targetMaxBytes: number;
    hardMaxBytes: number;
    targetTriangles: number;
    maxTextureSizePx: number;
    enableKtx2: boolean;
    enableMeshopt: boolean;
    timeoutSeconds: number;
    maxMemoryMb: number;
    maxCpuThreads: number;
  }>;
}>;

export function resolveDefaultPythonExecutable(
  repoRootDir: string,
  configuredBin?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = configuredBin?.trim();
  if (configured) return configured;

  const winVenv = path.join(
    repoRootDir,
    "apps",
    "photogrammetry-worker",
    ".venv",
    "Scripts",
    "python.exe",
  );
  if (existsSync(winVenv)) return winVenv;

  const posixVenv = path.join(
    repoRootDir,
    "apps",
    "photogrammetry-worker",
    ".venv",
    "bin",
    "python",
  );
  if (existsSync(posixVenv)) return posixVenv;

  return platform === "win32" ? "python" : "python3";
}

export function buildSanitizedChildEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): Readonly<Record<string, string>> {
  // Isolated allowlisted env: never propagate DB/Redis/Auth secrets to child subprocesses.
  const childEnv: Record<string, string> = {
    PATH: env.PATH ?? "",
  };
  if (platform === "win32") {
    if (env.SYSTEMROOT) childEnv.SYSTEMROOT = env.SYSTEMROOT;
    if (env.COMSPEC) childEnv.COMSPEC = env.COMSPEC;
    if (env.WINDIR) childEnv.WINDIR = env.WINDIR;
  }
  if (env.PHOTOGRAMMETRY_EXTERNAL_CMD) {
    childEnv.PHOTOGRAMMETRY_EXTERNAL_CMD = env.PHOTOGRAMMETRY_EXTERNAL_CMD;
  }
  if (env.PHOTOGRAMMETRY_EXTERNAL_VERSION) {
    childEnv.PHOTOGRAMMETRY_EXTERNAL_VERSION = env.PHOTOGRAMMETRY_EXTERNAL_VERSION;
  }
  if (env.TOKTX_PATH) childEnv.TOKTX_PATH = env.TOKTX_PATH;
  if (env.KTX_CLI_PATH) childEnv.KTX_CLI_PATH = env.KTX_CLI_PATH;
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    childEnv.OTEL_EXPORTER_OTLP_ENDPOINT = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  }
  return Object.freeze(childEnv);
}

export function readKtxCliPaths(): { toktxPath?: string; ktxCliPath?: string } {
  return {
    ...(process.env.TOKTX_PATH ? { toktxPath: process.env.TOKTX_PATH } : {}),
    ...(process.env.KTX_CLI_PATH ? { ktxCliPath: process.env.KTX_CLI_PATH } : {}),
  };
}

export function parseWorkerConfig(
  env: Record<string, string | undefined>,
  paths?: {
    repoRootDir?: string;
    workerPackageRoot?: string;
    platform?: NodeJS.Platform;
  },
): WorkerConfig {
  const parsed = workerEnvSchema.safeParse(env);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const field = firstIssue?.path.join(".");
    const message = firstIssue?.message ?? "Invalid worker configuration";
    throw new Error(field ? `Invalid worker configuration (${field}): ${message}` : message);
  }
  const raw = parsed.data;

  const moduleUrl = new URL(import.meta.url);
  const repoRootDir = paths?.repoRootDir ?? fileURLToPath(new URL("../../..", moduleUrl));
  const workerPackageRoot = paths?.workerPackageRoot ?? fileURLToPath(new URL("..", moduleUrl));

  const engineParsed = photogrammetryEngineIdSchema.safeParse(
    raw.PHOTOGRAMMETRY_ENGINE?.trim() || "colmap_openmvs",
  );
  if (!engineParsed.success) {
    throw new Error("Invalid PHOTOGRAMMETRY_ENGINE configuration");
  }

  const outboxBasePollMs = boundedPollInt(raw.WORKER_OUTBOX_POLL_MS, 2_000, 500);
  const outboxIdlePollMs = Math.max(outboxBasePollMs, 5_000);
  const heartbeatIntervalMs = boundedPollInt(raw.WORKER_HEARTBEAT_MS, 5_000, 1_000);
  const staleAfterMs = Math.max(
    heartbeatIntervalMs * 3,
    boundedPollInt(raw.WORKER_STALE_MS, 20_000, 1_000),
  );
  const jobTimeoutMs = boundedPollInt(raw.WORKER_JOB_TIMEOUT_MS, 300_000, 5_000);
  const simulatedStageMs = boundedPollInt(raw.WORKER_SIMULATED_STAGE_MS, 0, 0);

  const targetMaxBytes = boundedIntEnv(
    raw.PHOTOGRAMMETRY_TARGET_MAX_BYTES,
    MODEL_TARGET_MAX_BYTE_SIZE,
    1024 * 1024,
  );
  const hardMaxBytes = boundedIntEnv(
    raw.PHOTOGRAMMETRY_HARD_MAX_BYTES,
    MODEL_HARD_MAX_BYTE_SIZE,
    targetMaxBytes,
  );

  const pipelineConfig = Object.freeze({
    engine: engineParsed.data,
    targetMaxBytes,
    hardMaxBytes,
    targetTriangles: boundedIntEnv(raw.PHOTOGRAMMETRY_TARGET_TRIANGLES, 35_000, 500, 250_000),
    maxTextureSizePx: boundedIntEnv(raw.PHOTOGRAMMETRY_MAX_TEXTURE_PX, 1024, 256, 4096),
    enableKtx2: raw.PHOTOGRAMMETRY_ENABLE_KTX2 !== "false",
    enableMeshopt: raw.PHOTOGRAMMETRY_ENABLE_MESHOPT !== "false",
    timeoutSeconds: Math.max(10, Math.floor(jobTimeoutMs / 1_000)),
    maxMemoryMb: boundedIntEnv(raw.PHOTOGRAMMETRY_MAX_MEMORY_MB, 2048, 128, 65_536),
    maxCpuThreads: boundedIntEnv(raw.PHOTOGRAMMETRY_MAX_CPU_THREADS, 4, 1, 64),
  });

  const workDir = raw.PHOTOGRAMMETRY_WORK_DIR?.trim();

  return Object.freeze({
    databaseUrl: raw.DATABASE_URL,
    redisUrl: raw.REDIS_URL,
    repoRootDir,
    workerPackageRoot,
    captureStorageDir: path.resolve(repoRootDir, raw.CAPTURE_STORAGE_DIR),
    modelStorageDir: path.resolve(repoRootDir, raw.MODEL_STORAGE_DIR),
    pythonModuleRoot: path.resolve(repoRootDir, raw.PHOTOGRAMMETRY_MODULE_ROOT),
    pythonExecutable: resolveDefaultPythonExecutable(
      repoRootDir,
      raw.PHOTOGRAMMETRY_PYTHON_BIN,
      paths?.platform,
    ),
    tempWorkRoot: workDir ? path.resolve(repoRootDir, workDir) : null,
    outboxBasePollMs,
    outboxIdlePollMs,
    heartbeatIntervalMs,
    staleAfterMs,
    jobTimeoutMs,
    simulatedStageMs,
    workerPoolMax: boundedIntEnv(raw.WORKER_PG_POOL_MAX, 3, 1, 10),
    telemetryEndpoint: raw.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318",
    processorMode: raw.WORKER_PROCESSOR_MODE?.trim() || "photogrammetry",
    allowTestFixture: raw.PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE === "1",
    childBaseEnv: buildSanitizedChildEnv(env, paths?.platform),
    pipelineConfig,
  });
}

export function loadWorkerConfig(): WorkerConfig {
  return parseWorkerConfig(process.env);
}

export function readProcessChildEnv(): Readonly<Record<string, string>> {
  return buildSanitizedChildEnv(process.env);
}
