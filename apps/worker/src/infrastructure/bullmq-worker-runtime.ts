import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import {
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_PROCESSING_QUEUE_NAME,
  type CaptureProcessingJobPayload,
} from "@cardapio/contracts";
import type { CaptureJobRunner } from "../application/capture-job-processor.js";
import { PermanentProcessingError, type CaptureQueuePublisher } from "../domain/capture-job.js";
import { createJsonLogger, type Logger } from "../shared/logging/logger.js";

export class BullmqCaptureQueuePublisher implements CaptureQueuePublisher {
  private readonly queue: Queue<CaptureProcessingJobPayload>;

  constructor(redisUrl: string, logger: Logger = createJsonLogger()) {
    this.queue = new Queue<CaptureProcessingJobPayload>(CAPTURE_PROCESSING_QUEUE_NAME, {
      connection: {
        url: redisUrl,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 2_000,
        commandTimeout: 2_000,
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
      logger.warn("worker.queue_error", { errorType: error.name });
    });
  }

  async publishCaptureJob(payload: CaptureProcessingJobPayload): Promise<void> {
    await this.queue.add(CAPTURE_OUTBOX_EVENT_TYPE, payload, {
      jobId: payload.jobId,
    });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export function createBullmqCaptureWorker(input: {
  redisUrl: string;
  runner: CaptureJobRunner;
  concurrency?: number;
  lockDurationMs?: number;
  stalledIntervalMs?: number;
  logger?: Logger;
}): Worker<CaptureProcessingJobPayload> {
  const logger = input.logger ?? createJsonLogger();
  const worker = new Worker<CaptureProcessingJobPayload>(
    CAPTURE_PROCESSING_QUEUE_NAME,
    async (job: Job<CaptureProcessingJobPayload>, _token, signal) => {
      try {
        await input.runner.execute(job.data, job.attemptsMade, signal);
      } catch (error) {
        if (error instanceof PermanentProcessingError) {
          throw new UnrecoverableError(error.message);
        }
        throw error;
      }
    },
    {
      connection: {
        url: input.redisUrl,
        maxRetriesPerRequest: null,
        retryStrategy: (times: number) => Math.min(times * 1_000, 10_000),
      },
      concurrency: input.concurrency ?? 1,
      lockDuration: input.lockDurationMs ?? 30_000,
      stalledInterval: input.stalledIntervalMs ?? 15_000,
      maxStalledCount: 3,
    },
  );

  worker.on("error", (error) => {
    logger.warn("worker.redis_error", { errorType: error.name });
  });

  worker.on("stalled", (jobId) => {
    logger.warn("worker.job_stalled", { jobId });
  });

  return worker;
}
