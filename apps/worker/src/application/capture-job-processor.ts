import {
  assertValidCaptureJobTransition,
  captureProcessingJobPayloadSchema,
  captureProcessingStageSchema,
  type CaptureProcessingJobPayload,
} from "@cardapio/contracts";
import { metrics, trace, SpanStatusCode } from "@opentelemetry/api";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CaptureJobRepository,
  type CaptureProcessor,
  type CaptureProgressUpdate,
} from "../domain/capture-job.js";
import { createJsonLogger, type Logger } from "../shared/logging/logger.js";
import { sanitizeFailureReason } from "./failure-reason.js";

const meter = metrics.getMeter("@cardapio/worker");
const queueWaitDuration = meter.createHistogram("capture.queue.wait.duration", { unit: "ms" });
const processingDuration = meter.createHistogram("capture.processing.duration", { unit: "ms" });
const processingFailures = meter.createCounter("capture.processing.failures");
const tracer = trace.getTracer("@cardapio/worker");

export type CaptureJobRunnerOptions = {
  workerId: string;
  heartbeatIntervalMs?: number;
  staleAfterMs?: number;
  jobTimeoutMs?: number;
  now?: () => number;
  logger?: Logger;
};

export type JobExecutionOutcome =
  | { kind: "succeeded"; jobId: string; durationMs: number }
  | { kind: "skipped"; reason: "already_finished" | "not_found" }
  | { kind: "permanent_failure"; jobId: string; code: string; reason: string }
  | { kind: "retryable_failure"; jobId: string; code: string; reason: string };

function normalizeReportedProgress(update: CaptureProgressUpdate): CaptureProgressUpdate | null {
  const parsedStage = captureProcessingStageSchema.safeParse(update.stage);
  if (!parsedStage.success) return null;
  if (update.progressPercent === null) {
    return { stage: parsedStage.data, progressPercent: null };
  }
  if (!Number.isInteger(update.progressPercent)) return null;
  if (update.progressPercent < 0 || update.progressPercent > 100) return null;
  return { stage: parsedStage.data, progressPercent: update.progressPercent };
}

export class CaptureJobRunner {
  private readonly heartbeatIntervalMs: number;
  private readonly staleAfterMs: number;
  private readonly jobTimeoutMs: number;
  private readonly now: () => number;
  private readonly logger: Logger;

  constructor(
    private readonly jobRepository: CaptureJobRepository,
    private readonly processor: CaptureProcessor,
    private readonly options: CaptureJobRunnerOptions,
  ) {
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5_000;
    this.staleAfterMs = options.staleAfterMs ?? 20_000;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 300_000;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createJsonLogger();
  }

  async execute(
    rawPayload: unknown,
    bullmqAttemptsMade = 0,
    externalSignal?: AbortSignal,
    enqueuedAt?: number,
  ): Promise<JobExecutionOutcome> {
    const parsed = captureProcessingJobPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      throw new PermanentProcessingError(
        "invalid_job_payload",
        "Job payload failed schema validation",
      );
    }

    const payload: CaptureProcessingJobPayload = parsed.data;
    if (enqueuedAt !== undefined && Number.isFinite(enqueuedAt)) {
      queueWaitDuration.record(Math.max(0, this.now() - enqueuedAt));
    }
    const claim = await this.jobRepository.claimForExecution({
      jobId: payload.jobId,
      restaurantId: payload.restaurantId,
      captureId: payload.captureId,
      workerId: this.options.workerId,
      staleAfterMs: this.staleAfterMs,
    });

    if (claim.kind === "already_finished") {
      this.logger.info("job.duplicate_skipped", {
        jobId: payload.jobId,
        captureId: payload.captureId,
        existingStatus: claim.status,
      });
      return { kind: "skipped", reason: "already_finished" };
    }

    if (claim.kind === "not_found") {
      this.logger.warn("job.missing_skipped", {
        jobId: payload.jobId,
        captureId: payload.captureId,
      });
      return { kind: "skipped", reason: "not_found" };
    }

    if (claim.kind === "active_elsewhere") {
      throw new TransientProcessingError(
        "active_on_other_worker",
        "Job is actively locked by another worker",
      );
    }

    const { job, photos } = claim;
    this.logger.info("job.started", {
      jobId: job.id,
      captureId: job.captureId,
      dishId: job.dishId,
      previousStatus: job.previousStatus ?? "queued",
      status: job.status,
      startedAt: job.startedAt.toISOString(),
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      workerId: this.options.workerId,
    });

    const attemptAbortController = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      attemptAbortController.abort(new Error("Processing timeout exceeded"));
    }, this.jobTimeoutMs);

    const onExternalAbort = () => {
      attemptAbortController.abort(externalSignal?.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const heartbeatTimer = setInterval(() => {
      void this.jobRepository.heartbeat(job.id, this.options.workerId).catch((error) => {
        this.logger.warn("job.heartbeat_failed", {
          jobId: job.id,
          workerId: this.options.workerId,
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      });
    }, this.heartbeatIntervalMs);
    heartbeatTimer.unref();

    const reportProgress = async (update: CaptureProgressUpdate): Promise<void> => {
      if (!this.jobRepository.updateProgress || attemptAbortController.signal.aborted) return;
      const normalized = normalizeReportedProgress(update);
      if (!normalized) return;
      try {
        await this.jobRepository.updateProgress(job.id, this.options.workerId, normalized);
        this.logger.info("job.progress", {
          jobId: job.id,
          captureId: job.captureId,
          stage: normalized.stage,
          progressPercent: normalized.progressPercent,
        });
      } catch (error) {
        this.logger.warn("job.progress_update_failed", {
          jobId: job.id,
          workerId: this.options.workerId,
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      }
    };

    try {
      const processorStartedAt = performance.now();
      const artifact = await tracer.startActiveSpan("capture.photogrammetry", async (span) => {
        try {
          const result = await this.processor.process({
            job,
            photos,
            signal: attemptAbortController.signal,
            reportProgress,
          });
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (error) {
          span.recordException(error instanceof Error ? error : new Error("processing_failed"));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          processingDuration.record(Math.max(0, performance.now() - processorStartedAt));
        }
      });

      assertValidCaptureJobTransition(job.status, "succeeded");
      const finishedAtMs = this.now();
      const durationMs = Math.max(0, finishedAtMs - job.startedAt.getTime());
      await this.jobRepository.markSucceeded(
        job.id,
        this.options.workerId,
        durationMs,
        artifact ?? undefined,
      );
      this.logger.info("job.succeeded", {
        jobId: job.id,
        captureId: job.captureId,
        dishId: job.dishId,
        previousStatus: job.status,
        status: "succeeded",
        startedAt: job.startedAt.toISOString(),
        finishedAt: new Date(finishedAtMs).toISOString(),
        attemptCount: job.attemptCount,
        durationMs,
        ...(artifact
          ? {
              artifactVersion: artifact.artifactVersion,
              byteSize: artifact.byteSize,
              triangleCount: artifact.triangleCount,
              eligibleForPublish: artifact.eligibleForPublish,
            }
          : {}),
      });
      return { kind: "succeeded", jobId: job.id, durationMs };
    } catch (error) {
      const finishedAtMs = this.now();
      const durationMs = Math.max(0, finishedAtMs - job.startedAt.getTime());
      const failureCode = timedOut
        ? "processing_timeout"
        : error instanceof PermanentProcessingError || error instanceof TransientProcessingError
          ? error.code
          : "processing_error";
      const failureReason = timedOut
        ? "O processamento excedeu o tempo limite configurado."
        : sanitizeFailureReason(error, "Falha durante o processamento da captura.");
      processingFailures.add(1, { failure_code: failureCode });

      const attemptsExhausted =
        job.attemptCount >= job.maxAttempts || bullmqAttemptsMade + 1 >= job.maxAttempts;
      const isPermanent = error instanceof PermanentProcessingError || attemptsExhausted;

      if (isPermanent) {
        assertValidCaptureJobTransition(job.status, "failed");
        await this.jobRepository.markFailed(
          job.id,
          this.options.workerId,
          durationMs,
          failureCode,
          failureReason,
        );
        this.logger.error("job.failed", {
          jobId: job.id,
          captureId: job.captureId,
          dishId: job.dishId,
          previousStatus: job.status,
          status: "failed",
          startedAt: job.startedAt.toISOString(),
          finishedAt: new Date(finishedAtMs).toISOString(),
          attemptCount: job.attemptCount,
          durationMs,
          failureCode,
          permanent: error instanceof PermanentProcessingError,
        });
        throw new PermanentProcessingError(failureCode, failureReason);
      }

      assertValidCaptureJobTransition(job.status, "queued");
      await this.jobRepository.markRetryPending(
        job.id,
        this.options.workerId,
        failureCode,
        failureReason,
      );
      this.logger.warn("job.retry_scheduled", {
        jobId: job.id,
        captureId: job.captureId,
        dishId: job.dishId,
        previousStatus: job.status,
        status: "queued",
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        failureCode,
      });
      throw new TransientProcessingError(failureCode, failureReason);
    } finally {
      clearInterval(heartbeatTimer);
      clearTimeout(timeoutHandle);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }
}
