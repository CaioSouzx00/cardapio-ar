import type {
  AllowedCaptureMimeType,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_PROTOCOL_VERSION,
  CaptureAngleGroup,
  CaptureOrientation,
  CaptureProcessingJobPayload,
  CaptureProcessingStage,
  CaptureProcessingStatus,
  CaptureSource,
  CaptureStatus,
  CaptureValidationResult,
  MODEL_ARTIFACT_FORMAT,
  ModelCompressionInfo,
  ModelDimensions,
  ModelQualityMetrics,
  ModelRejectionNextAction,
  ModelReviewStatus,
  ModelValidationReport,
  ModelValidationStatus,
  PipelineConfigSnapshot,
} from "@cardapio/contracts";
import { DomainError } from "../../../shared/errors/domain-error.js";

export type DishCapturePhoto = {
  id: string;
  captureId: string;
  restaurantId: string;
  dishId: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  slotIndex: number;
  targetAngleDeg: number;
  storageKey: string;
  sha256Hex: string;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  locationMetadataStripped: boolean;
  capturedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type CaptureModelArtifact = {
  id: string;
  restaurantId: string;
  dishId: string;
  captureId: string;
  jobId: string;
  artifactVersion: number;
  format: typeof MODEL_ARTIFACT_FORMAT;
  storageKey: string;
  sha256Hex: string;
  byteSize: number;
  triangleCount: number;
  vertexCount: number;
  textureCount: number;
  pipelineVersion: string;
  engine: string;
  engineVersion: string;
  toolVersions: Record<string, string>;
  pipelineConfig: PipelineConfigSnapshot;
  dimensions: ModelDimensions;
  compression: ModelCompressionInfo;
  qualityMetrics: ModelQualityMetrics;
  validationStatus: ModelValidationStatus;
  validationReport: ModelValidationReport;
  eligibleForPublish: boolean;
  publishedAt: Date | null;
  reviewStatus: ModelReviewStatus;
  isCurrentlyPublished: boolean;
  reviewedAt: Date | null;
  reviewedByEmail: string | null;
  rejectionReason: string | null;
  requestedNextAction: ModelRejectionNextAction | null;
  createdAt: Date;
};

export function resolveModelReviewStatus(input: {
  eligibleForPublish: boolean;
  validationStatus: ModelValidationStatus;
  storedReviewStatus: "approved" | "rejected" | null;
}): ModelReviewStatus {
  if (!input.eligibleForPublish || input.validationStatus !== "passed") {
    return "not_eligible";
  }
  return input.storedReviewStatus ?? "pending_review";
}

export type CaptureProcessingJob = {
  id: string;
  restaurantId: string;
  dishId: string;
  captureId: string;
  status: CaptureProcessingStatus;
  currentStage: CaptureProcessingStage | null;
  progressPercent: number | null;
  progressUpdatedAt: Date | null;
  attemptCount: number;
  maxAttempts: number;
  workerId: string | null;
  queuedAt: Date;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  failureCode: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  modelArtifact: CaptureModelArtifact | null;
};

export type DishProcessingStatus = {
  dishId: string;
  latestCaptureId: string | null;
  captureStatus: CaptureStatus | null;
  photoCount: number;
  processingJob: CaptureProcessingJob | null;
};

export type CaptureOutboxEvent = {
  id: string;
  restaurantId: string;
  aggregateId: string;
  eventType: typeof CAPTURE_OUTBOX_EVENT_TYPE;
  payload: CaptureProcessingJobPayload;
  traceparent?: string | null;
  attempts: number;
  maxAttempts: number;
};

export type DishCapture = {
  id: string;
  restaurantId: string;
  dishId: string;
  createdByUserId: string;
  status: CaptureStatus;
  protocolVersion: typeof CAPTURE_PROTOCOL_VERSION;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  photos: DishCapturePhoto[];
  processingJob: CaptureProcessingJob | null;
};

export type UpsertCapturePhotoRecord = {
  restaurantId: string;
  dishId: string;
  captureId: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  slotIndex: number;
  targetAngleDeg: number;
  storageKey: string;
  sha256Hex: string;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  locationMetadataStripped: boolean;
  capturedAt: Date;
};

export type UpsertPhotoResult =
  | { kind: "saved"; capture: DishCapture; replacedStorageKey: string | null }
  | { kind: "not_found" }
  | { kind: "locked" }
  | { kind: "limit_exceeded" };

export type DeletePhotoResult =
  | { kind: "deleted"; capture: DishCapture; deletedStorageKey: string }
  | { kind: "not_found" }
  | { kind: "locked" };

export type SubmitCaptureResult =
  | {
      kind: "submitted";
      capture: DishCapture;
      outboxEvent: CaptureOutboxEvent | null;
      created: boolean;
    }
  | { kind: "not_found" }
  | { kind: "locked" }
  | { kind: "incomplete"; validation: CaptureValidationResult };

export type ReprocessCaptureResult =
  | {
      kind: "requeued";
      capture: DishCapture;
      outboxEvent: CaptureOutboxEvent;
    }
  | { kind: "not_found" }
  | { kind: "not_submitted" }
  | { kind: "in_progress" };

export interface CaptureReadRepository {
  dishExists(restaurantId: string, dishId: string): Promise<boolean>;
  listByDish(restaurantId: string, dishId: string): Promise<DishCapture[]>;
  listDishProcessingStatuses(restaurantId: string): Promise<DishProcessingStatus[]>;
  findDishProcessingStatus(
    restaurantId: string,
    dishId: string,
  ): Promise<DishProcessingStatus | null>;
  findById(restaurantId: string, dishId: string, captureId: string): Promise<DishCapture | null>;
  findProcessingJob(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureProcessingJob | null>;
  findModelArtifact(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureModelArtifact | null>;
  findPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    photoId: string,
  ): Promise<DishCapturePhoto | null>;
}

export interface CaptureWriteRepository {
  createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture | null>;
  upsertDraftPhoto(input: UpsertCapturePhotoRecord): Promise<UpsertPhotoResult>;
  deleteDraftPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    slotKey: string,
  ): Promise<DeletePhotoResult>;
  submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<SubmitCaptureResult>;
  reprocessCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<ReprocessCaptureResult>;
}

export interface CaptureOutboxDispatcher {
  dispatchPendingEvent(event: CaptureOutboxEvent): Promise<void>;
}

export interface PhotoStorage {
  save(storageKey: string, content: Buffer): Promise<void>;
  read(storageKey: string): Promise<Buffer | null>;
  remove(storageKey: string): Promise<void>;
}

export interface ModelArtifactStorage {
  read(storageKey: string): Promise<Buffer | null>;
}

export type CaptureDomainErrorCode =
  | "dish_not_found"
  | "capture_not_found"
  | "capture_locked"
  | "capture_not_submitted"
  | "processing_in_progress"
  | "capture_incomplete"
  | "invalid_image"
  | "insufficient_resolution"
  | "photo_too_large"
  | "slot_limit_exceeded"
  | "slot_mismatch";

export class CaptureDomainError extends DomainError {
  declare readonly code: CaptureDomainErrorCode;

  constructor(
    code: CaptureDomainErrorCode,
    message: string,
    public readonly validation?: CaptureValidationResult | undefined,
  ) {
    super(code, message, validation ? { validation } : undefined);
  }
}
