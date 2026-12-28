import {
  describeCaptureJobPresentation,
  evaluateCaptureProtocol,
  type CaptureModelArtifactDto,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
  type DishModelOverviewDto,
  type DishProcessingStatusDto,
  type ModelAuditEntryDto,
} from "@cardapio/contracts";
import type {
  CaptureModelArtifact,
  CaptureProcessingJob,
  DishCapture,
  DishProcessingStatus,
} from "../domain/capture.js";
import type { DishModelOverview, ModelAuditEntry } from "../../models/domain/model-publication.js";

export function toCaptureModelArtifactDto(artifact: CaptureModelArtifact): CaptureModelArtifactDto {
  return {
    id: artifact.id,
    captureId: artifact.captureId,
    dishId: artifact.dishId,
    jobId: artifact.jobId,
    artifactVersion: artifact.artifactVersion,
    format: artifact.format,
    sha256Hex: artifact.sha256Hex,
    byteSize: artifact.byteSize,
    triangleCount: artifact.triangleCount,
    vertexCount: artifact.vertexCount,
    textureCount: artifact.textureCount,
    pipelineVersion: artifact.pipelineVersion,
    engine: artifact.engine,
    engineVersion: artifact.engineVersion,
    toolVersions: artifact.toolVersions,
    dimensions: artifact.dimensions,
    compression: artifact.compression,
    qualityMetrics: artifact.qualityMetrics,
    validationStatus: artifact.validationStatus,
    validationReport: artifact.validationReport,
    eligibleForPublish: artifact.eligibleForPublish,
    publishedAt: artifact.publishedAt ? artifact.publishedAt.toISOString() : null,
    reviewStatus: artifact.reviewStatus,
    isCurrentlyPublished: artifact.isCurrentlyPublished,
    reviewedAt: artifact.reviewedAt ? artifact.reviewedAt.toISOString() : null,
    reviewedByEmail: artifact.reviewedByEmail,
    rejectionReason: artifact.rejectionReason,
    requestedNextAction: artifact.requestedNextAction,
    downloadUrl: `/api/admin/dishes/${encodeURIComponent(artifact.dishId)}/models/${encodeURIComponent(artifact.id)}`,
    createdAt: artifact.createdAt.toISOString(),
  };
}

export function toModelAuditEntryDto(entry: ModelAuditEntry): ModelAuditEntryDto {
  return {
    id: entry.id,
    dishId: entry.dishId,
    artifactId: entry.artifactId,
    artifactVersion: entry.artifactVersion,
    previousArtifactId: entry.previousArtifactId,
    previousArtifactVersion: entry.previousArtifactVersion,
    action: entry.action,
    actorUserId: entry.actorUserId,
    actorEmail: entry.actorEmail,
    reason: entry.reason,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toDishModelOverviewDto(overview: DishModelOverview): DishModelOverviewDto {
  return {
    dishId: overview.dishId,
    publishedArtifactId: overview.publishedArtifactId,
    publishedArtifactVersion: overview.publishedArtifactVersion,
    artifacts: overview.artifacts.map(toCaptureModelArtifactDto),
    auditLogs: overview.auditLogs.map(toModelAuditEntryDto),
  };
}

export function toCaptureProcessingJobDto(job: CaptureProcessingJob): CaptureProcessingJobDto {
  const modelArtifact = job.modelArtifact ? toCaptureModelArtifactDto(job.modelArtifact) : null;
  const presentation = describeCaptureJobPresentation({
    status: job.status,
    failureCode: job.failureCode,
    failureReason: job.failureReason,
    currentStage: job.currentStage,
    hasModelArtifact: modelArtifact !== null,
  });

  const isProcessing = job.status === "processing";
  const progressPercent =
    isProcessing &&
    job.progressPercent !== null &&
    Number.isInteger(job.progressPercent) &&
    job.progressPercent >= 0 &&
    job.progressPercent <= 100
      ? job.progressPercent
      : null;

  return {
    id: job.id,
    captureId: job.captureId,
    dishId: job.dishId,
    status: job.status,
    statusLabel: presentation.statusLabel,
    statusMessage: presentation.statusMessage,
    nextAction: presentation.nextAction,
    nextStepMessage: presentation.nextStepMessage,
    currentStage: isProcessing ? job.currentStage : null,
    currentStageLabel: presentation.currentStageLabel,
    progressPercent,
    progressUpdatedAt:
      isProcessing && job.progressUpdatedAt ? job.progressUpdatedAt.toISOString() : null,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    queuedAt: job.queuedAt.toISOString(),
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    lastHeartbeatAt: job.lastHeartbeatAt ? job.lastHeartbeatAt.toISOString() : null,
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
    durationMs: job.durationMs,
    failureCode: job.status === "failed" ? job.failureCode : null,
    failureReason: presentation.failureReason,
    updatedAt: job.updatedAt.toISOString(),
    modelArtifact,
  };
}

export function toDishProcessingStatusDto(entry: DishProcessingStatus): DishProcessingStatusDto {
  return {
    dishId: entry.dishId,
    latestCaptureId: entry.latestCaptureId,
    captureStatus: entry.captureStatus,
    photoCount: entry.photoCount,
    processingJob: entry.processingJob ? toCaptureProcessingJobDto(entry.processingJob) : null,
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
