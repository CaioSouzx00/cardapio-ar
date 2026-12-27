import {
  captureProcessingJobPayloadSchema,
  type CaptureProcessingJobPayload,
} from "@cardapio/contracts";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CaptureJobRepository,
  type CaptureProcessor,
} from "../domain/capture-job.js";
import { sanitizeFailureReason } from "./backoff.js";

export type CaptureJobRunnerOptions = {
  workerId: string;
  heartbeatIntervalMs?: number;
  staleAfterMs?: number;
  jobTimeoutMs?: number;
  now?: () => number;
};

export type JobExecutionOutcome =
  | { kind: "succeeded"; jobId: string; durationMs: number }
  | { kind: "skipped"; reason: "already_finished" | "not_found" }
  | { kind: "permanent_failure"; jobId: string; code: string; reason: string }
  | { kind: "retryable_failure"; jobId: string; code: string; reason: string };

export class CaptureJobRunner {
  private readonly heartbeatIntervalMs: number;
  private readonly staleAfterMs: number;
  private readonly jobTimeoutMs: number;
  private readonly now: () => number;

  constructor(
    private readonly jobRepository: CaptureJobRepository,
    private readonly processor: CaptureProcessor,
    private readonly options: CaptureJobRunnerOptions,
  ) {
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5_000;
    this.staleAfterMs = options.staleAfterMs ?? 20_000;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 300_000;
    this.now = options.now ?? Date.now;
  }

  async execute(
    rawPayload: unknown,
    bullmqAttemptsMade = 0,
    externalSignal?: AbortSignal,
  ): Promise<JobExecutionOutcome> {
    const parsed = captureProcessingJobPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      throw new PermanentProcessingError(
        "invalid_job_payload",
        "Job payload failed schema validation",
      );
    }

    const payload: CaptureProcessingJobPayload = parsed.data;
    const claim = await this.jobRepository.claimForExecution({
      jobId: payload.jobId,
      restaurantId: payload.restaurantId,
      captureId: payload.captureId,
      workerId: this.options.workerId,
      staleAfterMs: this.staleAfterMs,
    });

    if (claim.kind === "already_finished") {
      console.info(
        JSON.stringify({
          event: "job.duplicate_skipped",
          jobId: payload.jobId,
          captureId: payload.captureId,
          existingStatus: claim.status,
        }),
      );
      return { kind: "skipped", reason: "already_finished" };
    }

    if (claim.kind === "not_found") {
      console.warn(
        JSON.stringify({
          event: "job.missing_skipped",
          jobId: payload.jobId,
          captureId: payload.captureId,
        }),
      );
      return { kind: "skipped", reason: "not_found" };
    }

    if (claim.kind === "active_elsewhere") {
      throw new TransientProcessingError(
        "active_on_other_worker",
        "Job is actively locked by another worker",
      );
    }

    const { job, photos } = claim;
    console.info(
      JSON.stringify({
        event: "job.started",
        jobId: job.id,
        captureId: job.captureId,
        dishId: job.dishId,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        workerId: this.options.workerId,
      }),
    );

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
        console.warn(
          JSON.stringify({
            event: "job.heartbeat_failed",
            jobId: job.id,
            workerId: this.options.workerId,
            errorType: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      });
    }, this.heartbeatIntervalMs);
    heartbeatTimer.unref();

    try {
      const artifact = await this.processor.process({
        job,
        photos,
        signal: attemptAbortController.signal,
      });

      const durationMs = Math.max(0, this.now() - job.startedAt.getTime());
      await this.jobRepository.markSucceeded(
        job.id,
        this.options.workerId,
        durationMs,
        artifact ?? undefined,
      );
      console.info(
        JSON.stringify({
          event: "job.succeeded",
          jobId: job.id,
          captureId: job.captureId,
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
        }),
      );
      return { kind: "succeeded", jobId: job.id, durationMs };
    } catch (error) {
      const durationMs = Math.max(0, this.now() - job.startedAt.getTime());
      const failureCode = timedOut
        ? "processing_timeout"
        : error instanceof PermanentProcessingError || error instanceof TransientProcessingError
          ? error.code
          : "processing_error";
      const failureReason = timedOut
        ? "O processamento excedeu o tempo limite configurado."
        : sanitizeFailureReason(error, "Falha durante o processamento da captura.");

      const attemptsExhausted =
        job.attemptCount >= job.maxAttempts || bullmqAttemptsMade + 1 >= job.maxAttempts;
      const isPermanent = error instanceof PermanentProcessingError || attemptsExhausted;

      if (isPermanent) {
        await this.jobRepository.markFailed(
          job.id,
          this.options.workerId,
          durationMs,
          failureCode,
          failureReason,
        );
        console.error(
          JSON.stringify({
            event: "job.failed",
            jobId: job.id,
            captureId: job.captureId,
            attemptCount: job.attemptCount,
            durationMs,
            failureCode,
            permanent: error instanceof PermanentProcessingError,
          }),
        );
        throw new PermanentProcessingError(failureCode, failureReason);
      }

      await this.jobRepository.markRetryPending(
        job.id,
        this.options.workerId,
        failureCode,
        failureReason,
      );
      console.warn(
        JSON.stringify({
          event: "job.retry_scheduled",
          jobId: job.id,
          captureId: job.captureId,
          attemptCount: job.attemptCount,
          maxAttempts: job.maxAttempts,
          failureCode,
        }),
      );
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
