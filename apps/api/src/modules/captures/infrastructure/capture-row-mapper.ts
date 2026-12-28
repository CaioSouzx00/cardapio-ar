import type { Pool, PoolClient } from "pg";
import type {
  AllowedCaptureMimeType,
  CaptureAngleGroup,
  CaptureOrientation,
  CaptureSource,
  CaptureStatus,
  CAPTURE_PROTOCOL_VERSION,
} from "@cardapio/contracts";
import type {
  CaptureModelArtifact,
  CaptureProcessingJob,
  DishCapture,
  DishCapturePhoto,
} from "../domain/capture.js";
import {
  JOB_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_JOIN,
  mapModelArtifactRow,
  type JobRow,
  type ModelArtifactRow,
} from "../../../shared/db/capture-artifact-mapper.js";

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

export const CAPTURE_COLUMNS =
  "id, restaurant_id, dish_id, created_by_user_id, status, protocol_version, submitted_at, created_at, updated_at";

export const PHOTO_COLUMNS =
  "id, capture_id, restaurant_id, dish_id, slot_key, angle_group, slot_index, target_angle_deg, storage_key, sha256_hex, mime_type, byte_size, width, height, orientation, capture_source, location_metadata_stripped, captured_at, created_at, updated_at";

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

export async function loadCapturePhotos(
  client: Pool | PoolClient,
  restaurantId: string,
  captureId: string,
): Promise<DishCapturePhoto[]> {
  const result = await client.query<PhotoRow>(
    `SELECT ${PHOTO_COLUMNS} FROM dish_capture_photos WHERE restaurant_id = $1 AND capture_id = $2 ORDER BY angle_group, slot_index, created_at`,
    [restaurantId, captureId],
  );
  return result.rows.map(mapPhotoRow);
}

export async function loadLatestModelArtifact(
  client: Pool | PoolClient,
  restaurantId: string,
  captureId: string,
): Promise<CaptureModelArtifact | null> {
  const result = await client.query<ModelArtifactRow>(
    `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
     ${MODEL_ARTIFACT_ENRICHED_JOIN}
     WHERE a.restaurant_id = $1 AND a.capture_id = $2
     ORDER BY a.artifact_version DESC
     LIMIT 1`,
    [restaurantId, captureId],
  );
  return result.rows[0] ? mapModelArtifactRow(result.rows[0]) : null;
}

export async function loadCaptureJob(
  client: Pool | PoolClient,
  restaurantId: string,
  captureId: string,
): Promise<CaptureProcessingJob | null> {
  const [result, artifact] = await Promise.all([
    client.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND capture_id = $2`,
      [restaurantId, captureId],
    ),
    loadLatestModelArtifact(client, restaurantId, captureId),
  ]);
  return result.rows[0] ? mapJobRow(result.rows[0], artifact) : null;
}
