import {
  evaluateCaptureProtocol,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
} from "@cardapio/contracts";
import type { CaptureProcessingJob, DishCapture } from "../domain/capture.js";

export function toCaptureProcessingJobDto(job: CaptureProcessingJob): CaptureProcessingJobDto {
  return {
    id: job.id,
    captureId: job.captureId,
    dishId: job.dishId,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    queuedAt: job.queuedAt.toISOString(),
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    lastHeartbeatAt: job.lastHeartbeatAt ? job.lastHeartbeatAt.toISOString() : null,
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
    durationMs: job.durationMs,
    failureCode: job.failureCode,
    failureReason: job.failureReason,
    updatedAt: job.updatedAt.toISOString(),
  };
}

export function toCaptureSessionDto(capture: DishCapture): CaptureSessionDto {
  const photos = capture.photos.map((photo) => ({
    id: photo.id,
    slotKey: photo.slotKey,
    angleGroup: photo.angleGroup,
    slotIndex: photo.slotIndex,
    targetAngleDeg: photo.targetAngleDeg,
    mimeType: photo.mimeType,
    byteSize: photo.byteSize,
    width: photo.width,
    height: photo.height,
    orientation: photo.orientation,
    captureSource: photo.captureSource,
    locationMetadataStripped: photo.locationMetadataStripped,
    capturedAt: photo.capturedAt.toISOString(),
    createdAt: photo.createdAt.toISOString(),
  }));

  return {
    id: capture.id,
    dishId: capture.dishId,
    status: capture.status,
    protocolVersion: capture.protocolVersion,
    createdAt: capture.createdAt.toISOString(),
    updatedAt: capture.updatedAt.toISOString(),
    submittedAt: capture.submittedAt ? capture.submittedAt.toISOString() : null,
    photos,
    validation: evaluateCaptureProtocol(
      photos.map((photo) => ({
        slotKey: photo.slotKey,
        angleGroup: photo.angleGroup,
        width: photo.width,
        height: photo.height,
      })),
    ),
    processingJob: capture.processingJob ? toCaptureProcessingJobDto(capture.processingJob) : null,
  };
}
