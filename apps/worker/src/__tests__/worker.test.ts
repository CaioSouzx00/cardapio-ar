import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import {
  assertValidCaptureJobTransition,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_REQUIRED_SLOTS,
  MODEL_HARD_MAX_BYTE_SIZE,
  MODEL_TARGET_MAX_BYTE_SIZE,
  type CaptureProcessingJobPayload,
  type CaptureProcessingStage,
} from "@cardapio/contracts";
import { computeBackoffDelayMs } from "../application/backoff.js";
import { CaptureJobRunner } from "../application/capture-job-processor.js";
import { sanitizeFailureReason } from "../application/failure-reason.js";
import { OutboxPoller } from "../application/outbox-poller.js";
import { OutboxRelay } from "../application/outbox-relay.js";
import { CaptureValidationProcessor } from "../application/photo-integrity-processor.js";
import {
  parseWorkerConfig,
  readProcessChildEnv,
  resolveDefaultPythonExecutable,
} from "../config.js";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CaptureJobRepository,
  type CapturePhotoInput,
  type CaptureProcessor,
  type CaptureProgressUpdate,
  type CaptureQueuePublisher,
  type ClaimJobResult,
  type CompletedModelArtifact,
  type OutboxRepository,
  type PendingOutboxEvent,
} from "../domain/capture-job.js";
import { LocalPhotoReader } from "../infrastructure/local-photo-reader.js";
import {
  PythonPhotogrammetryProcessor,
  resolveDefaultGlbToolsCommand,
} from "../infrastructure/photogrammetry/python-photogrammetry-processor.js";

const execFileAsync = promisify(execFile);

const RESTAURANT_ID = "11111111-1111-4111-8111-111111111111";
const DISH_ID = "33333333-3333-4333-8333-333333333333";
const CAPTURE_ID = "55555555-5555-4555-8555-000000000001";
const JOB_ID = "77777777-7777-4777-8777-000000000001";
const EVENT_ID = "88888888-8888-4888-8888-000000000001";

type StoredOutbox = PendingOutboxEvent & {
  status: "pending" | "published" | "dead_letter";
  nextAttemptAt: Date;
  lastError: string | null;
};

type StoredJob = {
  id: string;
  restaurantId: string;
  dishId: string;
  captureId: string;
  status: "queued" | "processing" | "succeeded" | "failed";
  currentStage: CaptureProcessingStage | null;
  progressPercent: number | null;
  progressUpdatedAt: Date | null;
  attemptCount: number;
  maxAttempts: number;
  workerId: string | null;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  failureCode: string | null;
  failureReason: string | null;
};

class InMemoryOutboxRepo implements OutboxRepository {
  events = new Map<string, StoredOutbox>();
  jobs: Map<string, StoredJob>;

  constructor(jobs: Map<string, StoredJob>) {
    this.jobs = jobs;
  }

  async claimPendingBatch(limit: number, leaseMs: number): Promise<PendingOutboxEvent[]> {
    const now = Date.now();
    const claimed: PendingOutboxEvent[] = [];
    for (const event of this.events.values()) {
      if (claimed.length >= limit) break;
      if (event.status === "pending" && event.nextAttemptAt.getTime() <= now) {
        event.nextAttemptAt = new Date(now + leaseMs);
        claimed.push({
          id: event.id,
          restaurantId: event.restaurantId,
          aggregateId: event.aggregateId,
          eventType: event.eventType,
          payload: event.payload,
          ...(event.traceparent ? { traceparent: event.traceparent } : {}),
          attempts: event.attempts,
          maxAttempts: event.maxAttempts,
        });
      }
    }
    return claimed;
  }

  async markPublished(eventId: string): Promise<void> {
    const event = this.events.get(eventId);
    if (event && event.status === "pending") {
      event.status = "published";
      event.lastError = null;
    }
  }

  async recordRetry(
    eventId: string,
    attempts: number,
    nextAttemptAt: Date,
    lastError: string,
  ): Promise<void> {
    const event = this.events.get(eventId);
    if (event && event.status === "pending") {
      event.attempts = attempts;
      event.nextAttemptAt = nextAttemptAt;
      event.lastError = lastError;
    }
  }

  async markDeadLetter(
    eventId: string,
    jobId: string,
    attempts: number,
    lastError: string,
  ): Promise<void> {
    const event = this.events.get(eventId);
    if (event) {
      event.status = "dead_letter";
      event.attempts = attempts;
      event.lastError = lastError;
    }
    const job = this.jobs.get(jobId);
    if (job && job.status === "queued") {
      job.status = "failed";
      job.finishedAt = new Date();
      job.durationMs = 0;
      job.failureCode = "queue_publish_exhausted";
      job.failureReason = lastError;
    }
  }
}

class InMemoryJobRepo implements CaptureJobRepository {
  jobs = new Map<string, StoredJob>();
  photos = new Map<string, CapturePhotoInput[]>();
  artifacts: CompletedModelArtifact[] = [];
  progressUpdates: CaptureProgressUpdate[] = [];
  heartbeatCalls = 0;
  nowMs = () => Date.now();

  async claimForExecution(input: {
    jobId: string;
    restaurantId: string;
    captureId: string;
    workerId: string;
    staleAfterMs: number;
  }): Promise<ClaimJobResult> {
    const job = this.jobs.get(input.jobId);
    if (!job || job.restaurantId !== input.restaurantId || job.captureId !== input.captureId) {
      return { kind: "not_found" };
    }
    if (job.status === "succeeded" || job.status === "failed") {
      return { kind: "already_finished", status: job.status };
    }
    if (
      job.status === "processing" &&
      job.workerId !== null &&
      job.workerId !== input.workerId &&
      job.lastHeartbeatAt !== null &&
      this.nowMs() - job.lastHeartbeatAt.getTime() < input.staleAfterMs
    ) {
      return { kind: "active_elsewhere" };
    }

    const previousStatus = job.status;
    assertValidCaptureJobTransition(previousStatus, "processing", {
      allowStaleReclaim: previousStatus === "processing",
    });

    const now = new Date(this.nowMs());
    job.status = "processing";
    job.currentStage = null;
    job.progressPercent = null;
    job.progressUpdatedAt = null;
    job.workerId = input.workerId;
    job.attemptCount += 1;
    job.startedAt = job.startedAt ?? now;
    job.lastHeartbeatAt = now;

    return {
      kind: "claimed",
      job: {
        id: job.id,
        restaurantId: job.restaurantId,
        dishId: job.dishId,
        captureId: job.captureId,
        status: job.status,
        previousStatus,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        workerId: input.workerId,
        startedAt: job.startedAt,
        nextArtifactVersion: this.artifacts.length + 1,
      },
      photos: this.photos.get(job.captureId) ?? [],
    };
  }

  async heartbeat(jobId: string, workerId: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return false;
    job.lastHeartbeatAt = new Date(this.nowMs());
    this.heartbeatCalls += 1;
    return true;
  }

  async updateProgress(
    jobId: string,
    workerId: string,
    update: CaptureProgressUpdate,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return false;
    const now = new Date(this.nowMs());
    job.currentStage = update.stage;
    job.progressPercent = update.progressPercent;
    job.progressUpdatedAt = now;
    job.lastHeartbeatAt = now;
    this.progressUpdates.push(update);
    return true;
  }

  async markSucceeded(
    jobId: string,
    workerId: string,
    durationMs: number,
    artifact?: CompletedModelArtifact,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return false;
    assertValidCaptureJobTransition(job.status, "succeeded");
    job.status = "succeeded";
    job.currentStage = null;
    job.progressPercent = null;
    job.progressUpdatedAt = null;
    job.finishedAt = new Date(this.nowMs());
    job.durationMs = durationMs;
    job.failureCode = null;
    job.failureReason = null;
    if (artifact) {
      this.artifacts.push(artifact);
    }
    return true;
  }

  async markRetryPending(
    jobId: string,
    workerId: string,
    failureCode: string,
    failureReason: string,
  ): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return;
    assertValidCaptureJobTransition(job.status, "queued");
    job.status = "queued";
    job.currentStage = null;
    job.progressPercent = null;
    job.progressUpdatedAt = null;
    job.workerId = null;
    job.failureCode = failureCode;
    job.failureReason = failureReason;
  }

  async markFailed(
    jobId: string,
    workerId: string,
    durationMs: number,
    failureCode: string,
    failureReason: string,
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return false;
    assertValidCaptureJobTransition(job.status, "failed");
    job.status = "failed";
    job.currentStage = null;
    job.progressPercent = null;
    job.progressUpdatedAt = null;
    job.finishedAt = new Date(this.nowMs());
    job.durationMs = durationMs;
    job.failureCode = failureCode;
    job.failureReason = failureReason;
    return true;
  }
}

function makeQueuedJob(maxAttempts = 3): StoredJob {
  return {
    id: JOB_ID,
    restaurantId: RESTAURANT_ID,
    dishId: DISH_ID,
    captureId: CAPTURE_ID,
    status: "queued",
    currentStage: null,
    progressPercent: null,
    progressUpdatedAt: null,
    attemptCount: 0,
    maxAttempts,
    workerId: null,
    startedAt: null,
    lastHeartbeatAt: null,
    finishedAt: null,
    durationMs: null,
    failureCode: null,
    failureReason: null,
  };
}

function makePayload(): CaptureProcessingJobPayload {
  return {
    jobId: JOB_ID,
    captureId: CAPTURE_ID,
    dishId: DISH_ID,
    restaurantId: RESTAURANT_ID,
    protocolVersion: "v1",
  };
}

let tempDir = "";

before(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-worker-test-"));
});

after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe("worker outbox relay, idempotency, heartbeat, retries, and failure handling", () => {
  it("recovers unpublished outbox events after API crash and handles duplicate deliveries without duplicating queue jobs", async () => {
    const jobRepo = new InMemoryJobRepo();
    jobRepo.jobs.set(JOB_ID, makeQueuedJob());
    const outboxRepo = new InMemoryOutboxRepo(jobRepo.jobs);
    const payload = makePayload();
    const traceparent = "00-11111111111141118111111111111111-2222222222224222-01";
    outboxRepo.events.set(EVENT_ID, {
      id: EVENT_ID,
      restaurantId: RESTAURANT_ID,
      aggregateId: JOB_ID,
      eventType: CAPTURE_OUTBOX_EVENT_TYPE,
      payload,
      traceparent,
      attempts: 0,
      maxAttempts: 3,
      status: "pending",
      nextAttemptAt: new Date(0),
      lastError: null,
    });

    const queueJobs = new Map<string, CaptureProcessingJobPayload>();
    let publishedTraceparent: string | null | undefined;
    let failMarkPublishedOnce = true;
    const deduplicatingQueue: CaptureQueuePublisher = {
      async publishCaptureJob(p, context) {
        publishedTraceparent = context;
        if (!queueJobs.has(p.jobId)) queueJobs.set(p.jobId, p);
      },
    };

    const originalMarkPublished = outboxRepo.markPublished.bind(outboxRepo);
    outboxRepo.markPublished = async (eventId: string) => {
      if (failMarkPublishedOnce) {
        failMarkPublishedOnce = false;
        throw new Error("Simulated crash before marking published");
      }
      await originalMarkPublished(eventId);
    };

    const relay = new OutboxRelay(outboxRepo, deduplicatingQueue, {
      leaseMs: 0,
      baseDelayMs: 0,
      jitterRatio: 0,
    });

    // First relay attempt publishes to queue then crashes before markPublished -> scheduled for retry.
    const first = await relay.relayOnce();
    assert.equal(first.retried, 1);
    assert.equal(queueJobs.size, 1);
    assert.equal(publishedTraceparent, traceparent);
    assert.equal(outboxRepo.events.get(EVENT_ID)?.status, "pending");

    // Second relay attempt redelivers cleanly, deduplicated by jobId, and marks published.
    outboxRepo.events.get(EVENT_ID)!.nextAttemptAt = new Date(0);
    const second = await relay.relayOnce();
    assert.equal(second.published, 1);
    assert.equal(queueJobs.size, 1);
    assert.equal(outboxRepo.events.get(EVENT_ID)?.status, "published");
  });

  it("applies exponential backoff with jitter when queue is unavailable and marks job failed on dead-letter exhaustion", async () => {
    assert.equal(
      computeBackoffDelayMs({
        attempt: 1,
        baseDelayMs: 1_000,
        maxDelayMs: 10_000,
        jitterRatio: 0,
      }),
      1_000,
    );
    assert.equal(
      computeBackoffDelayMs({
        attempt: 3,
        baseDelayMs: 1_000,
        maxDelayMs: 10_000,
        jitterRatio: 0.25,
        random: () => 1,
      }),
      5_000,
    );

    const jobRepo = new InMemoryJobRepo();
    jobRepo.jobs.set(JOB_ID, makeQueuedJob());
    const outboxRepo = new InMemoryOutboxRepo(jobRepo.jobs);
    outboxRepo.events.set(EVENT_ID, {
      id: EVENT_ID,
      restaurantId: RESTAURANT_ID,
      aggregateId: JOB_ID,
      eventType: CAPTURE_OUTBOX_EVENT_TYPE,
      payload: makePayload(),
      attempts: 1,
      maxAttempts: 2,
      status: "pending",
      nextAttemptAt: new Date(0),
      lastError: null,
    });

    const failingQueue: CaptureQueuePublisher = {
      async publishCaptureJob() {
        throw new Error("Redis connection refused ECONNREFUSED");
      },
    };

    const relay = new OutboxRelay(outboxRepo, failingQueue, { leaseMs: 100 });
    const summary = await relay.relayOnce();
    assert.equal(summary.deadLettered, 1);
    assert.equal(outboxRepo.events.get(EVENT_ID)?.status, "dead_letter");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "failed");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.failureCode, "queue_publish_exhausted");
  });

  it("validates sanitized capture files on storage, updates heartbeat, and ignores duplicate redeliveries after completion", async () => {
    const jobRepo = new InMemoryJobRepo();
    jobRepo.jobs.set(JOB_ID, makeQueuedJob());
    const photos: CapturePhotoInput[] = [];
    for (const [idx, slot] of CAPTURE_REQUIRED_SLOTS.entries()) {
      const storageKey = `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}.jpg`;
      const bytes = Buffer.from(`clean-jpeg-${slot.slotKey}`);
      await writeFile(path.join(tempDir, storageKey), bytes);
      photos.push({
        id: `66666666-6666-4666-8666-${String(idx + 1).padStart(12, "0")}`,
        slotKey: slot.slotKey,
        angleGroup: slot.angleGroup,
        storageKey,
        sha256Hex: createHash("sha256").update(bytes).digest("hex"),
        byteSize: bytes.byteLength,
        width: 1280,
        height: 720,
      });
    }
    jobRepo.photos.set(CAPTURE_ID, photos);

    const processor = new CaptureValidationProcessor(new LocalPhotoReader(tempDir), 40);
    const runner = new CaptureJobRunner(jobRepo, processor, {
      workerId: "worker-1",
      heartbeatIntervalMs: 10,
      staleAfterMs: 5_000,
      jobTimeoutMs: 5_000,
    });

    const outcome = await runner.execute(makePayload(), 0);
    assert.equal(outcome.kind, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.currentStage, null);
    assert.equal(jobRepo.jobs.get(JOB_ID)?.progressPercent, null);
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 1);
    assert.ok((jobRepo.jobs.get(JOB_ID)?.durationMs ?? -1) >= 0);
    assert.ok(jobRepo.heartbeatCalls >= 1);
    assert.ok(
      jobRepo.progressUpdates.some(
        (u) => u.stage === "photo_validation" && u.progressPercent === 100,
      ),
    );

    // Duplicate message delivery after completion is a safe no-op.
    const duplicate = await runner.execute(makePayload(), 0);
    assert.deepEqual(duplicate, { kind: "skipped", reason: "already_finished" });
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 1);
  });

  it("handles worker crash recovery via stale heartbeat and protects active worker from concurrent duplicate delivery", async () => {
    let clock = 100_000;
    const jobRepo = new InMemoryJobRepo();
    jobRepo.nowMs = () => clock;
    const crashedJob = makeQueuedJob(3);
    crashedJob.status = "processing";
    crashedJob.workerId = "worker-crashed";
    crashedJob.attemptCount = 1;
    crashedJob.startedAt = new Date(clock);
    crashedJob.lastHeartbeatAt = new Date(clock);
    jobRepo.jobs.set(JOB_ID, crashedJob);

    const noopProcessor: CaptureProcessor = {
      async process() {},
    };
    const worker2 = new CaptureJobRunner(jobRepo, noopProcessor, {
      workerId: "worker-2",
      staleAfterMs: 20_000,
      now: () => clock,
    });

    // While heartbeat is still fresh, duplicate delivery does not steal execution.
    clock += 5_000;
    await assert.rejects(
      () => worker2.execute(makePayload(), 0),
      (err: unknown) =>
        err instanceof TransientProcessingError && err.code === "active_on_other_worker",
    );

    // After worker-crashed heartbeat expires, worker-2 reclaims and finishes the job.
    clock += 20_000;
    const recovered = await worker2.execute(makePayload(), 1);
    assert.equal(recovered.kind, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 2);
  });

  it("retries transient failures up to maxAttempts, records attempts/duration/reason, and stops on permanent failure or timeout", async () => {
    const jobRepo = new InMemoryJobRepo();
    jobRepo.jobs.set(JOB_ID, makeQueuedJob(2));

    let calls = 0;
    const flakyProcessor: CaptureProcessor = {
      async process() {
        calls += 1;
        if (calls === 1) throw new Error("Temporary I/O glitch at C:\\private\\file.jpg");
      },
    };
    const runner = new CaptureJobRunner(jobRepo, flakyProcessor, {
      workerId: "worker-retry",
      heartbeatIntervalMs: 1_000,
      jobTimeoutMs: 2_000,
    });

    await assert.rejects(
      () => runner.execute(makePayload(), 0),
      (err: unknown) => err instanceof TransientProcessingError,
    );
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "queued");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 1);
    assert.equal(jobRepo.jobs.get(JOB_ID)?.failureReason, "Temporary I/O glitch at [path]");

    const retryOk = await runner.execute(makePayload(), 1);
    assert.equal(retryOk.kind, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "succeeded");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 2);
    assert.equal(jobRepo.jobs.get(JOB_ID)?.failureReason, null);

    // Permanent failure ends immediately in failed without exhausting retries.
    const permanentJob = makeQueuedJob(5);
    jobRepo.jobs.set(JOB_ID, permanentJob);
    const permanentRunner = new CaptureJobRunner(
      jobRepo,
      {
        async process() {
          throw new PermanentProcessingError("missing_capture_photo", "Photo missing on disk");
        },
      },
      { workerId: "worker-perm" },
    );
    await assert.rejects(
      () => permanentRunner.execute(makePayload(), 0),
      (err: unknown) =>
        err instanceof PermanentProcessingError && err.code === "missing_capture_photo",
    );
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "failed");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 1);
    assert.equal(jobRepo.jobs.get(JOB_ID)?.failureCode, "missing_capture_photo");

    // Timeout aborts long execution and marks failed when attempts reach maxAttempts.
    const timeoutJob = makeQueuedJob(1);
    jobRepo.jobs.set(JOB_ID, timeoutJob);
    const timeoutRunner = new CaptureJobRunner(
      jobRepo,
      {
        async process({ signal }) {
          await new Promise<void>((_, reject) => {
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        },
      },
      { workerId: "worker-timeout", jobTimeoutMs: 25, heartbeatIntervalMs: 10 },
    );
    await assert.rejects(
      () => timeoutRunner.execute(makePayload(), 0),
      (err: unknown) =>
        err instanceof PermanentProcessingError && err.code === "processing_timeout",
    );
    assert.equal(jobRepo.jobs.get(JOB_ID)?.status, "failed");
    assert.equal(jobRepo.jobs.get(JOB_ID)?.failureCode, "processing_timeout");
  });

  it("sanitizes filesystem paths, URLs, stack traces, and control characters from failure messages", () => {
    const cleaned = sanitizeFailureReason(
      new Error(
        "Failed reading /var/lib/captures/secret.jpg\nand C:\\Users\\admin\\key at Worker.run (/app/src/index.ts:10:2) redis://user:pass@127.0.0.1:6379",
      ),
      "fallback",
    );
    assert.equal(cleaned.includes("/var/lib"), false);
    assert.equal(cleaned.includes("C:\\Users"), false);
    assert.equal(cleaned.includes("redis://"), false);
    assert.equal(cleaned.includes("127.0.0.1"), false);
    assert.equal(cleaned.includes("/app/src"), false);
    assert.equal(cleaned.includes("\n"), false);
  });

  it("parses worker config with Zod defaults/clamps and requires explicit storage/module paths", () => {
    assert.throws(
      () =>
        parseWorkerConfig({
          DATABASE_URL: "postgresql://user:pass@localhost/db",
          REDIS_URL: "redis://localhost:6379",
        }),
      /CAPTURE_STORAGE_DIR/,
    );

    const cfg = parseWorkerConfig(
      {
        DATABASE_URL: "postgresql://user:pass@localhost/db",
        REDIS_URL: "redis://localhost:6379",
        CAPTURE_STORAGE_DIR: "./apps/api/storage/captures",
        MODEL_STORAGE_DIR: "./apps/api/storage/models",
        PHOTOGRAMMETRY_MODULE_ROOT: "./apps/photogrammetry-worker/src",
        WORKER_PG_POOL_MAX: "99",
        PHOTOGRAMMETRY_TARGET_TRIANGLES: "100",
      },
      { repoRootDir: "/repo", workerPackageRoot: "/repo/apps/worker" },
    );
    assert.equal(Object.isFrozen(cfg), true);
    assert.equal(cfg.workerPoolMax, 10);
    assert.equal(cfg.pipelineConfig.targetTriangles, 500);
    assert.equal(cfg.captureStorageDir, path.resolve("/repo", "./apps/api/storage/captures"));
    assert.equal(cfg.pythonModuleRoot, path.resolve("/repo", "./apps/photogrammetry-worker/src"));
  });

  it("schedules active, idle backoff, and error recovery ticks in OutboxPoller with fake clock", async () => {
    const scheduled: Array<{
      delayMs: number;
      cleared: boolean;
      fn: () => void;
      unref: () => void;
    }> = [];
    const errors: Array<{ event: string; errorType: unknown }> = [];
    let nextSummary: { claimed: number; published: number; retried: number; deadLettered: number } =
      { claimed: 1, published: 1, retried: 0, deadLettered: 0 };
    let shouldThrow = false;

    const poller = new OutboxPoller(
      {
        async relayOnce() {
          if (shouldThrow) throw new Error("db unavailable");
          return nextSummary;
        },
      },
      {
        basePollMs: 2_000,
        idlePollMs: 5_000,
        logger: {
          info() {},
          warn() {},
          error(event, fields) {
            errors.push({ event, errorType: fields?.errorType });
          },
        },
        setTimer(fn, delayMs) {
          const entry = { delayMs, cleared: false, fn, unref() {} };
          scheduled.push(entry);
          return entry;
        },
        clearTimer(handle) {
          (handle as { cleared: boolean }).cleared = true;
        },
      },
    );

    assert.equal(await poller.tickOnce(), 1_000);
    nextSummary = { claimed: 0, published: 0, retried: 0, deadLettered: 0 };
    assert.equal(await poller.tickOnce(), 3_000);
    assert.equal(await poller.tickOnce(), 4_000);
    assert.equal(await poller.tickOnce(), 5_000);

    shouldThrow = true;
    assert.equal(await poller.tickOnce(), 5_000);
    assert.deepEqual(errors, [{ event: "worker.outbox_tick_failed", errorType: "Error" }]);

    shouldThrow = false;
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(scheduled.length, 1);
    poller.stop();
    assert.equal(scheduled[0]?.cleared, true);
  });
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

function makeValidRgbPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("Python photogrammetry pipeline, Meshopt/glTF validation, isolation, and reprocessing", () => {
  const workerPackageRoot = fileURLToPath(new URL("../..", import.meta.url));
  const repoRootDir = path.resolve(workerPackageRoot, "../..");
  const pythonModuleRoot = path.join(repoRootDir, "apps", "photogrammetry-worker", "src");

  it("isolates child env from DB/Redis secrets and cleans up temp workspace on failure, OOM, and timeout", async () => {
    const caseDir = await mkdtemp(path.join(tempDir, "isolation-"));
    const photoDir = path.join(caseDir, "photos");
    const modelDir = path.join(caseDir, "models");
    const workRoot = path.join(caseDir, "work");
    const harnessRoot = path.join(caseDir, "fake_py");
    const pkgDir = path.join(harnessRoot, "photogrammetry_worker");
    await mkdir(photoDir, { recursive: true });
    await mkdir(modelDir, { recursive: true });
    await mkdir(workRoot, { recursive: true });
    await mkdir(pkgDir, { recursive: true });

    const pngBytes = makeValidRgbPng(1280, 720, [195, 120, 72]);
    const photos: CapturePhotoInput[] = [];
    for (const [idx, slot] of CAPTURE_REQUIRED_SLOTS.entries()) {
      const storageKey = `10000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}.png`;
      await writeFile(path.join(photoDir, storageKey), pngBytes);
      photos.push({
        id: `20000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
        slotKey: slot.slotKey,
        angleGroup: slot.angleGroup,
        storageKey,
        sha256Hex: createHash("sha256").update(pngBytes).digest("hex"),
        byteSize: pngBytes.byteLength,
        width: 1280,
        height: 720,
      });
    }

    // Write a tiny standalone harness module mimicking photogrammetry_worker CLI to test env isolation, OOM, and timeout
    const modeFile = path.join(harnessRoot, "mode.txt");
    await writeFile(modeFile, "env_check");
    await writeFile(path.join(pkgDir, "__init__.py"), "");
    await writeFile(
      path.join(pkgDir, "__main__.py"),
      `import json, os, pathlib, sys, time
mode = pathlib.Path(${JSON.stringify(modeFile)}).read_text(encoding="utf-8").strip()
assert "DATABASE_URL" not in os.environ, "DATABASE_URL leaked"
assert "REDIS_URL" not in os.environ, "REDIS_URL leaked"
assert "AUTH_ENCRYPTION_KEY" not in os.environ, "AUTH_ENCRYPTION_KEY leaked"
if mode == "oom":
    sys.exit(137)
if mode == "timeout":
    time.sleep(5)
print(json.dumps({
    "status": "failed",
    "pipelineVersion": "1.0.0",
    "engine": "colmap_openmvs",
    "engineVersion": "test",
    "toolVersions": {},
    "pipelineConfig": {
        "engine": "colmap_openmvs",
        "targetMaxBytes": 10485760,
        "hardMaxBytes": 12582912,
        "targetTriangles": 35000,
        "maxTextureSizePx": 1024,
        "enableKtx2": True,
        "enableMeshopt": True,
        "timeoutSeconds": 60,
        "maxMemoryMb": 2048,
        "maxCpuThreads": 2
    },
    "durationMs": 1,
    "stageDurationsMs": {},
    "stage": "photogrammetry",
    "failureCode": "photogrammetry_engine_unavailable",
    "failureReason": "Motor ausente para teste.",
    "retryable": False,
    "validationReport": None
}))
sys.exit(2)
`,
    );

    const prevDb = process.env.DATABASE_URL;
    const prevRedis = process.env.REDIS_URL;
    const prevKey = process.env.AUTH_ENCRYPTION_KEY;
    process.env.DATABASE_URL = "postgresql://secret:secret@localhost/db";
    process.env.REDIS_URL = "redis://secret@localhost:6379";
    process.env.AUTH_ENCRYPTION_KEY = "super-secret-key";

    try {
      const pythonBin = resolveDefaultPythonExecutable(repoRootDir);
      const baseConfig = {
        engine: "colmap_openmvs" as const,
        targetMaxBytes: MODEL_TARGET_MAX_BYTE_SIZE,
        hardMaxBytes: MODEL_HARD_MAX_BYTE_SIZE,
        targetTriangles: 3_000,
        maxTextureSizePx: 512,
        enableKtx2: true,
        enableMeshopt: true,
        timeoutSeconds: 30,
        maxMemoryMb: 2048,
        maxCpuThreads: 2,
      };

      const processor = new PythonPhotogrammetryProcessor({
        photoStorageDir: photoDir,
        modelStorageDir: modelDir,
        tempWorkRoot: workRoot,
        pythonExecutable: pythonBin,
        pythonModuleRoot: harnessRoot,
        childBaseEnv: readProcessChildEnv(),
        pipelineConfig: baseConfig,
      });

      const jobRepo = new InMemoryJobRepo();
      jobRepo.photos.set(CAPTURE_ID, photos);

      // 1. Secret stripping + permanent failure handling
      jobRepo.jobs.set(JOB_ID, makeQueuedJob(3));
      const runner = new CaptureJobRunner(jobRepo, processor, {
        workerId: "worker-iso",
        jobTimeoutMs: 5_000,
      });
      await assert.rejects(
        () => runner.execute(makePayload(), 0),
        (err: unknown) =>
          err instanceof PermanentProcessingError &&
          err.code === "photogrammetry_engine_unavailable",
      );
      assert.deepEqual(await readdir(workRoot), []);
      assert.deepEqual(await readdir(modelDir), []);

      // 2. OOM (exit code 137) -> permanent oom_killed failure
      await writeFile(modeFile, "oom");
      jobRepo.jobs.set(JOB_ID, makeQueuedJob(3));
      await assert.rejects(
        () => runner.execute(makePayload(), 0),
        (err: unknown) => err instanceof PermanentProcessingError && err.code === "oom_killed",
      );
      assert.deepEqual(await readdir(workRoot), []);

      // 3. Timeout kills child process cleanly and cleans staging workspace
      await writeFile(modeFile, "timeout");
      jobRepo.jobs.set(JOB_ID, makeQueuedJob(1));
      const timeoutRunner = new CaptureJobRunner(jobRepo, processor, {
        workerId: "worker-to",
        jobTimeoutMs: 150,
        heartbeatIntervalMs: 50,
      });
      await assert.rejects(
        () => timeoutRunner.execute(makePayload(), 0),
        (err: unknown) =>
          err instanceof PermanentProcessingError && err.code === "processing_timeout",
      );
      assert.deepEqual(await readdir(workRoot), []);
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDb;
      if (prevRedis === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevRedis;
      if (prevKey === undefined) delete process.env.AUTH_ENCRYPTION_KEY;
      else process.env.AUTH_ENCRYPTION_KEY = prevKey;
    }
  });

  it("runs end-to-end Python pipeline + Meshopt + Khronos gltf-validator and supports immutable versioned reprocessing", async () => {
    const pythonBin = resolveDefaultPythonExecutable(repoRootDir);
    const glbToolsCmd = resolveDefaultGlbToolsCommand(workerPackageRoot);
    assert.ok(glbToolsCmd, "glb-tools-cli entrypoint must resolve");

    // Verify Python worker packages are installed before running full pipeline integration
    try {
      await execFileAsync(pythonBin, ["-c", "import photogrammetry_worker, trimesh, xatlas"], {
        env: { ...process.env, PYTHONPATH: pythonModuleRoot },
        timeout: 10_000,
      });
    } catch {
      return;
    }

    const caseDir = await mkdtemp(path.join(tempDir, "e2e-3d-"));
    const photoDir = path.join(caseDir, "photos");
    const modelDir = path.join(caseDir, "models");
    const workRoot = path.join(caseDir, "work");
    await mkdir(photoDir, { recursive: true });
    await mkdir(modelDir, { recursive: true });
    await mkdir(workRoot, { recursive: true });

    const pngBytes = makeValidRgbPng(1280, 720, [204, 128, 72]);
    const photos: CapturePhotoInput[] = [];
    for (const [idx, slot] of CAPTURE_REQUIRED_SLOTS.entries()) {
      const storageKey = `30000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}.png`;
      await writeFile(path.join(photoDir, storageKey), pngBytes);
      photos.push({
        id: `40000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
        slotKey: slot.slotKey,
        angleGroup: slot.angleGroup,
        storageKey,
        sha256Hex: createHash("sha256").update(pngBytes).digest("hex"),
        byteSize: pngBytes.byteLength,
        width: 1280,
        height: 720,
      });
    }

    const processor = new PythonPhotogrammetryProcessor({
      photoStorageDir: photoDir,
      modelStorageDir: modelDir,
      tempWorkRoot: workRoot,
      pythonExecutable: pythonBin,
      pythonModuleRoot,
      glbToolsCommand: glbToolsCmd,
      allowTestFixture: true,
      childBaseEnv: readProcessChildEnv(),
      pipelineConfig: {
        engine: "test_fixture",
        targetMaxBytes: MODEL_TARGET_MAX_BYTE_SIZE,
        hardMaxBytes: MODEL_HARD_MAX_BYTE_SIZE,
        targetTriangles: 3_000,
        maxTextureSizePx: 512,
        enableKtx2: true,
        enableMeshopt: true,
        timeoutSeconds: 120,
        maxMemoryMb: 2048,
        maxCpuThreads: 2,
      },
    });

    const jobRepo = new InMemoryJobRepo();
    jobRepo.photos.set(CAPTURE_ID, photos);
    jobRepo.jobs.set(JOB_ID, makeQueuedJob(2));

    const runner = new CaptureJobRunner(jobRepo, processor, {
      workerId: "worker-e2e",
      heartbeatIntervalMs: 1_000,
      jobTimeoutMs: 120_000,
    });

    const outcome1 = await runner.execute(makePayload(), 0);
    assert.equal(outcome1.kind, "succeeded");
    assert.equal(jobRepo.artifacts.length, 1);
    assert.ok(
      jobRepo.progressUpdates.some((u) => u.stage === "ingest" && u.progressPercent === 100),
    );
    assert.ok(
      jobRepo.progressUpdates.some(
        (u) => u.stage === "photogrammetry" && u.progressPercent === null,
      ),
    );
    assert.ok(
      jobRepo.progressUpdates.some((u) => u.stage === "store" && u.progressPercent === null),
    );

    const artifact1 = jobRepo.artifacts[0]!;
    assert.equal(artifact1.artifactVersion, 1);
    assert.equal(artifact1.eligibleForPublish, true);
    assert.equal(artifact1.validationReport.valid, true);
    assert.equal(artifact1.validationReport.validatorName, "gltf-validator");
    assert.equal(artifact1.validationReport.errorCount, 0);
    assert.equal(artifact1.compression.meshoptApplied, true);
    assert.equal(artifact1.dimensions.centeredBaseAtOrigin, true);
    assert.ok(artifact1.byteSize > 0 && artifact1.byteSize < MODEL_TARGET_MAX_BYTE_SIZE);
    assert.ok(artifact1.triangleCount <= 3_500);
    assert.equal(artifact1.qualityMetrics.componentCountBeforeCleanup, 4);
    assert.equal(artifact1.qualityMetrics.componentCountAfterCleanup, 2);

    // Open exported Meshopt GLB with glTF-Transform NodeIO + MeshoptDecoder to prove reference decode works
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
    const glbBytes1 = new Uint8Array(await readFile(path.join(modelDir, artifact1.storageKey)));
    const doc = await io.readBinary(glbBytes1);
    assert.ok(doc.getRoot().listMeshes().length > 0);
    assert.ok(doc.getRoot().listTextures().length > 0);

    // Temp work root must be completely clean after run
    assert.deepEqual(await readdir(workRoot), []);

    // Reprocessing creates immutable v2 without touching v1
    jobRepo.jobs.set(JOB_ID, makeQueuedJob(2));
    const outcome2 = await runner.execute(makePayload(), 0);
    assert.equal(outcome2.kind, "succeeded");
    assert.equal(jobRepo.artifacts.length, 2);
    const artifact2 = jobRepo.artifacts[1]!;
    assert.equal(artifact2.artifactVersion, 2);
    assert.notEqual(artifact2.storageKey, artifact1.storageKey);
    const modelFiles = await readdir(modelDir);
    assert.equal(modelFiles.length, 2);
  });
});
