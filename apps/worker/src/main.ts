import dotenv from "dotenv";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import {
  MODEL_HARD_MAX_BYTE_SIZE,
  MODEL_TARGET_MAX_BYTE_SIZE,
  photogrammetryEngineIdSchema,
} from "@cardapio/contracts";
import { CaptureJobRunner } from "./application/capture-job-processor.js";
import { OutboxRelay } from "./application/outbox-relay.js";
import { CaptureValidationProcessor } from "./application/photo-integrity-processor.js";
import type { CaptureProcessor } from "./domain/capture-job.js";
import {
  BullmqCaptureQueuePublisher,
  createBullmqCaptureWorker,
} from "./infrastructure/bullmq-worker-runtime.js";
import { LocalPhotoReader } from "./infrastructure/local-photo-reader.js";
import {
  PostgresCaptureJobRepository,
  PostgresOutboxRepository,
} from "./infrastructure/postgres-worker-repositories.js";
import {
  PythonPhotogrammetryProcessor,
  resolveDefaultGlbToolsCommand,
  resolveDefaultPythonExecutable,
} from "./infrastructure/photogrammetry/python-photogrammetry-processor.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const databaseUrl = process.env.DATABASE_URL?.trim();
const redisUrl = process.env.REDIS_URL?.trim();
if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (!redisUrl) throw new Error("REDIS_URL is required");

const repoRootDir = fileURLToPath(new URL("../../..", import.meta.url));
const workerPackageRoot = fileURLToPath(new URL("..", import.meta.url));
const captureStorageDir = process.env.CAPTURE_STORAGE_DIR?.trim()
  ? path.resolve(repoRootDir, process.env.CAPTURE_STORAGE_DIR.trim())
  : fileURLToPath(new URL("../../api/storage/captures", import.meta.url));
const modelStorageDir = process.env.MODEL_STORAGE_DIR?.trim()
  ? path.resolve(repoRootDir, process.env.MODEL_STORAGE_DIR.trim())
  : fileURLToPath(new URL("../../api/storage/models", import.meta.url));

const workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
const outboxBasePollMs = Math.max(500, Number(process.env.WORKER_OUTBOX_POLL_MS ?? 2_000));
const outboxIdlePollMs = Math.max(outboxBasePollMs, 5_000);
const heartbeatIntervalMs = Math.max(1_000, Number(process.env.WORKER_HEARTBEAT_MS ?? 5_000));
const staleAfterMs = Math.max(
  heartbeatIntervalMs * 3,
  Number(process.env.WORKER_STALE_MS ?? 20_000),
);
const jobTimeoutMs = Math.max(5_000, Number(process.env.WORKER_JOB_TIMEOUT_MS ?? 300_000));
const simulatedStageMs = Math.max(0, Number(process.env.WORKER_SIMULATED_STAGE_MS ?? 0));
const workerPoolMax = Math.max(1, Math.min(10, Number(process.env.WORKER_PG_POOL_MAX ?? 3) || 3));

const engineParsed = photogrammetryEngineIdSchema.safeParse(
  process.env.PHOTOGRAMMETRY_ENGINE?.trim() || "colmap_openmvs",
);
if (!engineParsed.success) {
  throw new Error("Invalid PHOTOGRAMMETRY_ENGINE configuration");
}

const targetMaxBytes = Math.max(
  1024 * 1024,
  Number(process.env.PHOTOGRAMMETRY_TARGET_MAX_BYTES ?? MODEL_TARGET_MAX_BYTE_SIZE) ||
    MODEL_TARGET_MAX_BYTE_SIZE,
);
const hardMaxBytes = Math.max(
  targetMaxBytes,
  Number(process.env.PHOTOGRAMMETRY_HARD_MAX_BYTES ?? MODEL_HARD_MAX_BYTE_SIZE) ||
    MODEL_HARD_MAX_BYTE_SIZE,
);
const targetTriangles = Math.max(
  500,
  Math.min(250_000, Number(process.env.PHOTOGRAMMETRY_TARGET_TRIANGLES ?? 35_000) || 35_000),
);
const maxTextureSizePx = Math.max(
  256,
  Math.min(4096, Number(process.env.PHOTOGRAMMETRY_MAX_TEXTURE_PX ?? 1024) || 1024),
);
const maxMemoryMb = Math.max(
  128,
  Math.min(65_536, Number(process.env.PHOTOGRAMMETRY_MAX_MEMORY_MB ?? 2048) || 2048),
);
const maxCpuThreads = Math.max(
  1,
  Math.min(64, Number(process.env.PHOTOGRAMMETRY_MAX_CPU_THREADS ?? 4) || 4),
);

const pool = new Pool({
  connectionString: databaseUrl,
  max: workerPoolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "cardapio-worker",
});
const outboxRepository = new PostgresOutboxRepository(pool);
const jobRepository = new PostgresCaptureJobRepository(pool);
const queuePublisher = new BullmqCaptureQueuePublisher(redisUrl);
const outboxRelay = new OutboxRelay(outboxRepository, queuePublisher);

const processorMode = process.env.WORKER_PROCESSOR_MODE?.trim() || "photogrammetry";
const processor: CaptureProcessor =
  processorMode === "validation_only"
    ? new CaptureValidationProcessor(new LocalPhotoReader(captureStorageDir), simulatedStageMs)
    : new PythonPhotogrammetryProcessor({
        photoStorageDir: captureStorageDir,
        modelStorageDir,
        ...(process.env.PHOTOGRAMMETRY_WORK_DIR?.trim()
          ? { tempWorkRoot: path.resolve(repoRootDir, process.env.PHOTOGRAMMETRY_WORK_DIR.trim()) }
          : {}),
        pythonExecutable: resolveDefaultPythonExecutable(repoRootDir),
        pythonModuleRoot: path.join(repoRootDir, "apps", "photogrammetry-worker", "src"),
        glbToolsCommand: resolveDefaultGlbToolsCommand(workerPackageRoot),
        allowTestFixture: process.env.PHOTOGRAMMETRY_ALLOW_TEST_FIXTURE === "1",
        pipelineConfig: {
          engine: engineParsed.data,
          targetMaxBytes,
          hardMaxBytes,
          targetTriangles,
          maxTextureSizePx,
          enableKtx2: process.env.PHOTOGRAMMETRY_ENABLE_KTX2 !== "false",
          enableMeshopt: process.env.PHOTOGRAMMETRY_ENABLE_MESHOPT !== "false",
          timeoutSeconds: Math.max(10, Math.floor(jobTimeoutMs / 1_000)),
          maxMemoryMb,
          maxCpuThreads,
        },
      });

const runner = new CaptureJobRunner(jobRepository, processor, {
  workerId,
  heartbeatIntervalMs,
  staleAfterMs,
  jobTimeoutMs,
});

const worker = createBullmqCaptureWorker({ redisUrl, runner });

let stopping = false;
let outboxTimer: NodeJS.Timeout | undefined;
let idlePolls = 0;

function scheduleNextOutboxTick(delayMs: number): void {
  if (stopping) return;
  outboxTimer = setTimeout(() => {
    void tickOutbox();
  }, delayMs);
  outboxTimer.unref();
}

async function tickOutbox(): Promise<void> {
  if (stopping) return;
  let nextDelayMs = outboxBasePollMs;
  try {
    const summary = await outboxRelay.relayOnce();
    if (summary.claimed > 0) {
      idlePolls = 0;
      nextDelayMs = Math.min(1_000, outboxBasePollMs);
    } else {
      idlePolls = Math.min(idlePolls + 1, 3);
      nextDelayMs = Math.min(outboxIdlePollMs, outboxBasePollMs + idlePolls * 1_000);
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "worker.outbox_tick_failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    nextDelayMs = outboxIdlePollMs;
  }
  scheduleNextOutboxTick(nextDelayMs);
}

void tickOutbox();

console.info(JSON.stringify({ event: "worker.started", workerId, processorMode }));

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (outboxTimer) clearTimeout(outboxTimer);
  await worker.close().catch(() => undefined);
  await queuePublisher.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
}

process.once("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
