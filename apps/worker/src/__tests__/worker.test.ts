import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_REQUIRED_SLOTS,
  type CaptureProcessingJobPayload,
} from "@cardapio/contracts";
import { computeBackoffDelayMs, sanitizeFailureReason } from "../application/backoff.js";
import { CaptureJobRunner } from "../application/capture-job-processor.js";
import { OutboxRelay } from "../application/outbox-relay.js";
import { CaptureValidationProcessor } from "../application/photo-integrity-processor.js";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CaptureJobRepository,
  type CapturePhotoInput,
  type CaptureProcessor,
  type CaptureQueuePublisher,
  type ClaimJobResult,
  type OutboxRepository,
  type PendingOutboxEvent,
} from "../domain/capture-job.js";
import { LocalPhotoReader } from "../infrastructure/local-photo-reader.js";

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

    const now = new Date(this.nowMs());
    job.status = "processing";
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
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        workerId: input.workerId,
        startedAt: job.startedAt,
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

  async markSucceeded(jobId: string, workerId: string, durationMs: number): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "processing" || job.workerId !== workerId) return false;
    job.status = "succeeded";
    job.finishedAt = new Date(this.nowMs());
    job.durationMs = durationMs;
    job.failureCode = null;
    job.failureReason = null;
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
    job.status = "queued";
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
    job.status = "failed";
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
    outboxRepo.events.set(EVENT_ID, {
      id: EVENT_ID,
      restaurantId: RESTAURANT_ID,
      aggregateId: JOB_ID,
      eventType: CAPTURE_OUTBOX_EVENT_TYPE,
      payload,
      attempts: 0,
      maxAttempts: 3,
      status: "pending",
      nextAttemptAt: new Date(0),
      lastError: null,
    });

    const queueJobs = new Map<string, CaptureProcessingJobPayload>();
    let failMarkPublishedOnce = true;
    const deduplicatingQueue: CaptureQueuePublisher = {
      async publishCaptureJob(p) {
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
    assert.equal(jobRepo.jobs.get(JOB_ID)?.attemptCount, 1);
    assert.ok((jobRepo.jobs.get(JOB_ID)?.durationMs ?? -1) >= 0);
    assert.ok(jobRepo.heartbeatCalls >= 1);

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

  it("sanitizes filesystem paths and control characters from failure messages", () => {
    const cleaned = sanitizeFailureReason(
      new Error("Failed reading /var/lib/captures/secret.jpg\nand C:\\Users\\admin\\key"),
      "fallback",
    );
    assert.equal(cleaned.includes("/var/lib"), false);
    assert.equal(cleaned.includes("C:\\Users"), false);
    assert.equal(cleaned.includes("\n"), false);
  });
});
