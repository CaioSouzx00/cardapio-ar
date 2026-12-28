import dotenv from "dotenv";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { CaptureJobRunner } from "./application/capture-job-processor.js";
import { OutboxPoller } from "./application/outbox-poller.js";
import { OutboxRelay } from "./application/outbox-relay.js";
import { CaptureValidationProcessor } from "./application/photo-integrity-processor.js";
import { loadWorkerConfig } from "./config.js";
import type { CaptureProcessor } from "./domain/capture-job.js";
import {
  BullmqCaptureQueuePublisher,
  createBullmqCaptureWorker,
} from "./infrastructure/bullmq-worker-runtime.js";
import { LocalPhotoReader } from "./infrastructure/local-photo-reader.js";
import {
  PythonPhotogrammetryProcessor,
  resolveDefaultGlbToolsCommand,
} from "./infrastructure/photogrammetry/python-photogrammetry-processor.js";
import {
  PostgresCaptureJobRepository,
  PostgresOutboxRepository,
} from "./infrastructure/postgres-worker-repositories.js";
import { createJsonLogger } from "./shared/logging/logger.js";
import { startWorkerTelemetry } from "./shared/telemetry.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const config = loadWorkerConfig();
const telemetry = startWorkerTelemetry(config.telemetryEndpoint);
const logger = createJsonLogger();
const workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.workerPoolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: "cardapio-worker",
});

const outboxRepository = new PostgresOutboxRepository(pool);
const jobRepository = new PostgresCaptureJobRepository(pool);
const queuePublisher = new BullmqCaptureQueuePublisher(config.redisUrl, logger);
const outboxRelay = new OutboxRelay(outboxRepository, queuePublisher, { logger });

const processor: CaptureProcessor =
  config.processorMode === "validation_only"
    ? new CaptureValidationProcessor(
        new LocalPhotoReader(config.captureStorageDir),
        config.simulatedStageMs,
      )
    : new PythonPhotogrammetryProcessor({
        photoStorageDir: config.captureStorageDir,
        modelStorageDir: config.modelStorageDir,
        ...(config.tempWorkRoot ? { tempWorkRoot: config.tempWorkRoot } : {}),
        pythonExecutable: config.pythonExecutable,
        pythonModuleRoot: config.pythonModuleRoot,
        glbToolsCommand: resolveDefaultGlbToolsCommand(config.workerPackageRoot),
        allowTestFixture: config.allowTestFixture,
        childBaseEnv: config.childBaseEnv,
        pipelineConfig: config.pipelineConfig,
      });

const runner = new CaptureJobRunner(jobRepository, processor, {
  workerId,
  heartbeatIntervalMs: config.heartbeatIntervalMs,
  staleAfterMs: config.staleAfterMs,
  jobTimeoutMs: config.jobTimeoutMs,
  logger,
});

const worker = createBullmqCaptureWorker({ redisUrl: config.redisUrl, runner, logger });
const poller = new OutboxPoller(outboxRelay, {
  basePollMs: config.outboxBasePollMs,
  idlePollMs: config.outboxIdlePollMs,
  logger,
});

poller.start();
logger.info("worker.started", { workerId, processorMode: config.processorMode });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  poller.stop();
  await worker.close().catch(() => undefined);
  await queuePublisher.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  await telemetry.shutdown().catch(() => undefined);
}

process.once("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
