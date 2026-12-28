import { captureProcessingJobPayloadSchema } from "@cardapio/contracts";
import type { CaptureQueuePublisher, OutboxRepository } from "../domain/capture-job.js";
import { computeBackoffDelayMs, sanitizeFailureReason } from "./backoff.js";

export type OutboxRelayOptions = {
  batchSize?: number;
  leaseMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  random?: () => number;
  now?: () => number;
};

export type OutboxRelaySummary = {
  claimed: number;
  published: number;
  retried: number;
  deadLettered: number;
};

export class OutboxRelay {
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(
    private readonly outboxRepository: OutboxRepository,
    private readonly queuePublisher: CaptureQueuePublisher,
    options: OutboxRelayOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 20;
    this.leaseMs = options.leaseMs ?? 15_000;
    this.baseDelayMs = options.baseDelayMs ?? 1_000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.jitterRatio = options.jitterRatio ?? 0.25;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
  }

  async relayOnce(): Promise<OutboxRelaySummary> {
    const events = await this.outboxRepository.claimPendingBatch(this.batchSize, this.leaseMs);
    const summary: OutboxRelaySummary = {
      claimed: events.length,
      published: 0,
      retried: 0,
      deadLettered: 0,
    };

    for (const event of events) {
      const parsed = captureProcessingJobPayloadSchema.safeParse(event.payload);
      if (!parsed.success) {
        await this.outboxRepository.markDeadLetter(
          event.id,
          event.aggregateId,
          event.attempts + 1,
          "Invalid outbox payload schema",
        );
        summary.deadLettered += 1;
        console.error(
          JSON.stringify({
            event: "outbox.dead_letter",
            outboxEventId: event.id,
            jobId: event.aggregateId,
            reason: "invalid_payload",
          }),
        );
        continue;
      }

      try {
        await this.queuePublisher.publishCaptureJob(parsed.data);
        await this.outboxRepository.markPublished(event.id);
        summary.published += 1;
        console.info(
          JSON.stringify({
            event: "outbox.published",
            outboxEventId: event.id,
            jobId: parsed.data.jobId,
            captureId: parsed.data.captureId,
          }),
        );
      } catch (error) {
        const nextAttempts = event.attempts + 1;
        const reason = sanitizeFailureReason(error, "Queue publish failed");
        if (nextAttempts >= event.maxAttempts) {
          await this.outboxRepository.markDeadLetter(
            event.id,
            parsed.data.jobId,
            nextAttempts,
            reason,
          );
          summary.deadLettered += 1;
          console.error(
            JSON.stringify({
              event: "outbox.dead_letter",
              outboxEventId: event.id,
              jobId: parsed.data.jobId,
              captureId: parsed.data.captureId,
              previousStatus: "queued",
              status: "failed",
              failureCode: "queue_publish_exhausted",
              attempts: nextAttempts,
              errorType: error instanceof Error ? error.name : "UnknownError",
            }),
          );
        } else {
          const delayMs = computeBackoffDelayMs({
            attempt: nextAttempts,
            baseDelayMs: this.baseDelayMs,
            maxDelayMs: this.maxDelayMs,
            jitterRatio: this.jitterRatio,
            random: this.random,
          });
          const nextAttemptAt = new Date(this.now() + delayMs);
          await this.outboxRepository.recordRetry(event.id, nextAttempts, nextAttemptAt, reason);
          summary.retried += 1;
          console.warn(
            JSON.stringify({
              event: "outbox.retry_scheduled",
              outboxEventId: event.id,
              jobId: parsed.data.jobId,
              attempts: nextAttempts,
              delayMs,
            }),
          );
        }
      }
    }

    return summary;
  }
}
