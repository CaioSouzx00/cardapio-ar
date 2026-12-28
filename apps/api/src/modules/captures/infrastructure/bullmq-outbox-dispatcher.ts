import { Queue } from "bullmq";
import type { Pool } from "pg";
import {
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_PROCESSING_QUEUE_NAME,
  type CaptureProcessingJobPayload,
} from "@cardapio/contracts";
import type { CaptureOutboxDispatcher, CaptureOutboxEvent } from "../domain/capture.js";
import type { Logger } from "../../../shared/logging/logger.js";

const DISPATCH_TIMEOUT_MS = 1_500;

export class BullmqOutboxDispatcher implements CaptureOutboxDispatcher {
  private readonly queue: Queue<CaptureProcessingJobPayload>;

  constructor(
    private readonly pool: Pool,
    redisUrl: string,
    logger: Logger,
  ) {
    this.queue = new Queue<CaptureProcessingJobPayload>(CAPTURE_PROCESSING_QUEUE_NAME, {
      connection: {
        url: redisUrl,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 1_500,
        commandTimeout: 1_500,
        retryStrategy: (times: number) => Math.min(times * 1_000, 10_000),
      },
      defaultJobOptions: {
        attempts: CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
        backoff: {
          type: "exponential",
          delay: 2_000,
          jitter: 0.25,
        },
        removeOnComplete: { count: 1_000 },
        removeOnFail: false,
      },
    });
    this.queue.on("error", (error) => {
      logger.warn("capture.queue_error", { errorType: error.name });
    });
  }

  async dispatchPendingEvent(event: CaptureOutboxEvent): Promise<void> {
    await Promise.race([
      this.queue.add(event.eventType, event.payload, {
        jobId: event.payload.jobId,
        ...(event.traceparent ? { telemetry: { metadata: event.traceparent } } : {}),
      }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("Redis enqueue timed out"));
        }, DISPATCH_TIMEOUT_MS);
        timer.unref();
      }),
    ]);

    await this.pool.query(
      `UPDATE capture_outbox_events
       SET status = 'published', published_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [event.id],
    );
  }

  async ping(): Promise<boolean> {
    try {
      const client = await this.queue.client;
      const info = await Promise.race([
        client.info(),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Redis ping timed out")), 1_000);
          timer.unref();
        }),
      ]);
      return info.length > 0;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
