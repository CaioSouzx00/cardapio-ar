import { z } from "zod";
import { captureModelArtifactDtoSchema } from "../model-artifact.js";
import {
  captureJobNextActionSchema,
  captureProcessingStageSchema,
  captureProcessingStatusSchema,
} from "./status.js";

export const captureProcessingJobDtoSchema = z
  .object({
    id: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    status: captureProcessingStatusSchema,
    statusLabel: z.string().min(1).max(64),
    statusMessage: z.string().min(1).max(300),
    nextAction: captureJobNextActionSchema,
    nextStepMessage: z.string().min(1).max(300).nullable(),
    currentStage: captureProcessingStageSchema.nullable(),
    currentStageLabel: z.string().min(1).max(120).nullable(),
    progressPercent: z.number().int().min(0).max(100).nullable(),
    progressUpdatedAt: z.string().datetime().nullable(),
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
