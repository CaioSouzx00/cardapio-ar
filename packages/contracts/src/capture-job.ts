import { z } from "zod";
import { CAPTURE_PROTOCOL_VERSION } from "./capture-protocol.js";
import { captureModelArtifactDtoSchema } from "./model-artifact.js";

export const CAPTURE_PROCESSING_QUEUE_NAME = "capture-processing" as const;
export const CAPTURE_OUTBOX_EVENT_TYPE = "capture.processing.requested" as const;
export const CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS = 5;
export const CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS = 10;

export const captureProcessingStatuses = ["queued", "processing", "succeeded", "failed"] as const;
export type CaptureProcessingStatus = (typeof captureProcessingStatuses)[number];
export const captureProcessingStatusSchema = z.enum(captureProcessingStatuses);

export const captureProcessingJobPayloadSchema = z
  .object({
    jobId: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    restaurantId: z.string().uuid(),
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION),
  })
  .strict();

export type CaptureProcessingJobPayload = z.infer<typeof captureProcessingJobPayloadSchema>;

export const captureProcessingJobDtoSchema = z
  .object({
    id: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    status: captureProcessingStatusSchema,
    attemptCount: z.number().int().min(0),
    maxAttempts: z.number().int().min(1),
    queuedAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    lastHeartbeatAt: z.string().datetime().nullable(),
    finishedAt: z.string().datetime().nullable(),
    durationMs: z.number().int().min(0).nullable(),
    failureCode: z.string().nullable(),
    failureReason: z.string().nullable(),
    updatedAt: z.string().datetime(),
    modelArtifact: captureModelArtifactDtoSchema.nullable().default(null),
  })
  .strict();

export type CaptureProcessingJobDto = z.infer<typeof captureProcessingJobDtoSchema>;
