import { z } from "zod";

export const CAPTURE_PROCESSING_QUEUE_NAME = "capture-processing" as const;
export const CAPTURE_OUTBOX_EVENT_TYPE = "capture.processing.requested" as const;
export const CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS = 5;
export const CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS = 10;

export const captureProcessingStatuses = ["queued", "processing", "succeeded", "failed"] as const;
export type CaptureProcessingStatus = (typeof captureProcessingStatuses)[number];
export const captureProcessingStatusSchema = z.enum(captureProcessingStatuses);

export const CAPTURE_JOB_ALLOWED_TRANSITIONS: Record<
  CaptureProcessingStatus,
  readonly CaptureProcessingStatus[]
> = {
  queued: ["processing", "failed"],
  processing: ["queued", "succeeded", "failed"],
  succeeded: ["queued"],
  failed: ["queued"],
};

export function canTransitionCaptureJobStatus(
  from: CaptureProcessingStatus,
  to: CaptureProcessingStatus,
  options?: { allowStaleReclaim?: boolean },
): boolean {
  if (from === "processing" && to === "processing") {
    return Boolean(options?.allowStaleReclaim);
  }
  return CAPTURE_JOB_ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidCaptureJobTransition(
  from: CaptureProcessingStatus,
  to: CaptureProcessingStatus,
  options?: { allowStaleReclaim?: boolean },
): void {
  if (!canTransitionCaptureJobStatus(from, to, options)) {
    throw new Error(`Invalid capture job transition: ${from} -> ${to}`);
  }
}

export const captureProcessingStages = [
  "photo_validation",
  "ingest",
  "photogrammetry",
  "mesh_optimize",
  "compress_export",
  "validate",
  "store",
] as const;
export type CaptureProcessingStage = (typeof captureProcessingStages)[number];
export const captureProcessingStageSchema = z.enum(captureProcessingStages);

export const captureJobNextActions = [
  "none",
  "wait",
  "review_model",
  "retry_processing",
  "retake_capture",
] as const;
export type CaptureJobNextAction = (typeof captureJobNextActions)[number];
export const captureJobNextActionSchema = z.enum(captureJobNextActions);
