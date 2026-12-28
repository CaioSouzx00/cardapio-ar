import {
  CAPTURE_OUTBOX_EVENT_TYPE,
  captureProcessingJobPayloadSchema,
  modelCompressionSchema,
  modelDimensionsSchema,
  modelQualityMetricsSchema,
  modelValidationReportSchema,
  pipelineConfigSnapshotSchema,
  toolVersionsRecordSchema,
  type AllowedCaptureMimeType,
  type CaptureAngleGroup,
  type CaptureOrientation,
  type CaptureProcessingStage,
  type CaptureProcessingStatus,
  type CaptureSource,
  type CaptureStatus,
  type CAPTURE_PROTOCOL_VERSION,
  type MODEL_ARTIFACT_FORMAT,
  type ModelRejectionNextAction,
  type ModelValidationStatus,
} from "@cardapio/contracts";
import {
  resolveModelReviewStatus,
  type CaptureModelArtifact,
  type CaptureOutboxEvent,
  type CaptureProcessingJob,
  type DishCapture,
  type DishCapturePhoto,
} from "../domain/capture.js";

export type CaptureRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  created_by_user_id: string;
  status: CaptureStatus;
  protocol_version: typeof CAPTURE_PROTOCOL_VERSION;
  submitted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type PhotoRow = {
  id: string;
  capture_id: string;
  restaurant_id: string;
  dish_id: string;
  slot_key: string;
  angle_group: CaptureAngleGroup;
  slot_index: number;
  target_angle_deg: number;
  storage_key: string;
  sha256_hex: string;
  mime_type: AllowedCaptureMimeType;
  byte_size: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  capture_source: CaptureSource;
  location_metadata_stripped: boolean;
  captured_at: Date;
  created_at: Date;
  updated_at: Date;
};

export type JobRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  capture_id: string;
  status: CaptureProcessingStatus;
  current_stage: CaptureProcessingStage | null;
  progress_percent: number | null;
  progress_updated_at: Date | null;
  attempt_count: number;
  max_attempts: number;
  worker_id: string | null;
  queued_at: Date;
  started_at: Date | null;
  last_heartbeat_at: Date | null;
  finished_at: Date | null;
  duration_ms: number | null;
  failure_code: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

export type ModelArtifactRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  capture_id: string;
  job_id: string;
  artifact_version: number;
  format: typeof MODEL_ARTIFACT_FORMAT;
  storage_key: string;
  sha256_hex: string;
  byte_size: number;
  triangle_count: number;
  vertex_count: number;
  texture_count: number;
  pipeline_version: string;
  engine: string;
  engine_version: string;
  tool_versions: unknown;
  pipeline_config: unknown;
  dimensions: unknown;
  compression: unknown;
  quality_metrics: unknown;
  validation_status: ModelValidationStatus;
  validation_report: unknown;
  eligible_for_publish: boolean;
  published_at: Date | null;
  created_at: Date;
  stored_review_status?: "approved" | "rejected" | null;
  is_currently_published?: boolean;
  reviewed_at?: Date | null;
  reviewed_by_email?: string | null;
  rejection_reason?: string | null;
  requested_next_action?: ModelRejectionNextAction | null;
};

export type OutboxRow = {
  id: string;
  restaurant_id: string;
  aggregate_id: string;
  event_type: typeof CAPTURE_OUTBOX_EVENT_TYPE;
  payload: unknown;
  attempts: number;
  max_attempts: number;
};

export const CAPTURE_COLUMNS =
  "id, restaurant_id, dish_id, created_by_user_id, status, protocol_version, submitted_at, created_at, updated_at";

export const PHOTO_COLUMNS =
  "id, capture_id, restaurant_id, dish_id, slot_key, angle_group, slot_index, target_angle_deg, storage_key, sha256_hex, mime_type, byte_size, width, height, orientation, capture_source, location_metadata_stripped, captured_at, created_at, updated_at";

export const JOB_COLUMNS =
  "id, restaurant_id, dish_id, capture_id, status, current_stage, progress_percent, progress_updated_at, attempt_count, max_attempts, worker_id, queued_at, started_at, last_heartbeat_at, finished_at, duration_ms, failure_code, failure_reason, created_at, updated_at";

export const MODEL_ARTIFACT_ENRICHED_COLUMNS = `
  a.id, a.restaurant_id, a.dish_id, a.capture_id, a.job_id, a.artifact_version, a.format,
  a.storage_key, a.sha256_hex, a.byte_size, a.triangle_count, a.vertex_count, a.texture_count,
  a.pipeline_version, a.engine, a.engine_version, a.tool_versions, a.pipeline_config,
  a.dimensions, a.compression, a.quality_metrics, a.validation_status, a.validation_report,
  a.eligible_for_publish, a.published_at, a.created_at,
  cmr.review_status AS stored_review_status,
  (d.published_model_artifact_id = a.id) AS is_currently_published,
  cmr.reviewed_at,
  u.email AS reviewed_by_email,
  cmr.rejection_reason,
  cmr.requested_next_action
`;

export const MODEL_ARTIFACT_ENRICHED_JOIN = `
  FROM capture_model_artifacts a
  JOIN dishes d
    ON d.restaurant_id = a.restaurant_id
   AND d.id = a.dish_id
  LEFT JOIN capture_model_reviews cmr
    ON cmr.restaurant_id = a.restaurant_id
   AND cmr.dish_id = a.dish_id
   AND cmr.artifact_id = a.id
  LEFT JOIN admin_users u
    ON u.id = cmr.reviewed_by_user_id
`;

export const OUTBOX_COLUMNS =
  "id, restaurant_id, aggregate_id, event_type, payload, attempts, max_attempts";

export function mapPhotoRow(row: PhotoRow): DishCapturePhoto {
  return {
    id: row.id,
    captureId: row.capture_id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    slotKey: row.slot_key,
    angleGroup: row.angle_group,
    slotIndex: row.slot_index,
    targetAngleDeg: row.target_angle_deg,
    storageKey: row.storage_key,
    sha256Hex: row.sha256_hex,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    width: row.width,
    height: row.height,
    orientation: row.orientation,
    captureSource: row.capture_source,
    locationMetadataStripped: row.location_metadata_stripped,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapModelArtifactRow(row: ModelArtifactRow): CaptureModelArtifact {
  const storedReviewStatus = row.stored_review_status ?? null;
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    captureId: row.capture_id,
    jobId: row.job_id,
    artifactVersion: row.artifact_version,
    format: row.format,
    storageKey: row.storage_key,
    sha256Hex: row.sha256_hex,
    byteSize: row.byte_size,
    triangleCount: row.triangle_count,
    vertexCount: row.vertex_count,
    textureCount: row.texture_count,
    pipelineVersion: row.pipeline_version,
    engine: row.engine,
    engineVersion: row.engine_version,
    toolVersions: toolVersionsRecordSchema.parse(row.tool_versions),
    pipelineConfig: pipelineConfigSnapshotSchema.parse(row.pipeline_config),
    dimensions: modelDimensionsSchema.parse(row.dimensions),
    compression: modelCompressionSchema.parse(row.compression),
    qualityMetrics: modelQualityMetricsSchema.parse(row.quality_metrics),
    validationStatus: row.validation_status,
    validationReport: modelValidationReportSchema.parse(row.validation_report),
    eligibleForPublish: row.eligible_for_publish,
    publishedAt: row.published_at,
    reviewStatus: resolveModelReviewStatus({
      eligibleForPublish: row.eligible_for_publish,
      validationStatus: row.validation_status,
      storedReviewStatus,
    }),
    isCurrentlyPublished: Boolean(row.is_currently_published),
    reviewedAt: row.reviewed_at ?? null,
    reviewedByEmail: row.reviewed_by_email ?? null,
    rejectionReason: row.rejection_reason ?? null,
    requestedNextAction: row.requested_next_action ?? null,
    createdAt: row.created_at,
  };
}

export function mapJobRow(
  row: JobRow,
  modelArtifact: CaptureModelArtifact | null = null,
): CaptureProcessingJob {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    captureId: row.capture_id,
    status: row.status,
    currentStage: row.current_stage,
    progressPercent: row.progress_percent,
    progressUpdatedAt: row.progress_updated_at,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    workerId: row.worker_id,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    lastHeartbeatAt: row.last_heartbeat_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    failureCode: row.failure_code,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    modelArtifact,
  };
}

export function mapOutboxRow(row: OutboxRow): CaptureOutboxEvent {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    payload: captureProcessingJobPayloadSchema.parse(row.payload),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

export function mapCaptureRow(
  row: CaptureRow,
  photos: DishCapturePhoto[],
  processingJob: CaptureProcessingJob | null = null,
): DishCapture {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    createdByUserId: row.created_by_user_id,
    status: row.status,
    protocolVersion: row.protocol_version,
    submittedAt: row.submitted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    photos,
    processingJob,
  };
}
