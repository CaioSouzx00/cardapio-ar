import type {
  CAPTURE_OUTBOX_EVENT_TYPE,
  CaptureAngleGroup,
  CaptureProcessingJobPayload,
  CaptureProcessingStage,
  CaptureProcessingStatus,
  ModelCompressionInfo,
  ModelDimensions,
  ModelQualityMetrics,
  ModelValidationReport,
  PipelineConfigSnapshot,
} from "@cardapio/contracts";

export type PendingOutboxEvent = {
  id: string;
  restaurantId: string;
  aggregateId: string;
  eventType: typeof CAPTURE_OUTBOX_EVENT_TYPE;
  payload: CaptureProcessingJobPayload;
  traceparent?: string | null;
  attempts: number;
  maxAttempts: number;
};

export type ClaimedCaptureJob = {
  id: string;
  restaurantId: string;
  dishId: string;
  captureId: string;
  status: CaptureProcessingStatus;
  previousStatus?: CaptureProcessingStatus;
  attemptCount: number;
  maxAttempts: number;
  workerId: string;
  startedAt: Date;
  nextArtifactVersion: number;
};

export type CaptureProgressUpdate = {
  stage: CaptureProcessingStage;
  progressPercent: number | null;
};

export type CapturePhotoInput = {
  id: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  storageKey: string;
  sha256Hex: string;
  byteSize: number;
  width: number;
  height: number;
};

export type CompletedModelArtifact = {
  artifactVersion: number;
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
  validationReport: ModelValidationReport;
  eligibleForPublish: boolean;
};

export type ClaimJobResult =
  | { kind: "claimed"; job: ClaimedCaptureJob; photos: CapturePhotoInput[] }
  | { kind: "already_finished"; status: "succeeded" | "failed" }
  | { kind: "not_found" }
  | { kind: "active_elsewhere" };

export class PermanentProcessingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PermanentProcessingError";
  }
}

export class TransientProcessingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TransientProcessingError";
  }
}

export interface OutboxRepository {
  claimPendingBatch(limit: number, leaseMs: number): Promise<PendingOutboxEvent[]>;
  markPublished(eventId: string): Promise<void>;
  recordRetry(
    eventId: string,
    attempts: number,
    nextAttemptAt: Date,
    lastError: string,
  ): Promise<void>;
  markDeadLetter(
    eventId: string,
    jobId: string,
    attempts: number,
    lastError: string,
  ): Promise<void>;
}

export interface CaptureJobRepository {
  claimForExecution(input: {
    jobId: string;
    restaurantId: string;
    captureId: string;
    workerId: string;
    staleAfterMs: number;
  }): Promise<ClaimJobResult>;
  heartbeat(jobId: string, workerId: string): Promise<boolean>;
  updateProgress?(jobId: string, workerId: string, update: CaptureProgressUpdate): Promise<boolean>;
  markSucceeded(
    jobId: string,
    workerId: string,
    durationMs: number,
    artifact?: CompletedModelArtifact,
  ): Promise<boolean>;
  markRetryPending(
    jobId: string,
    workerId: string,
    failureCode: string,
    failureReason: string,
  ): Promise<void>;
  markFailed(
    jobId: string,
    workerId: string,
    durationMs: number,
    failureCode: string,
    failureReason: string,
  ): Promise<boolean>;
}

export interface CaptureQueuePublisher {
  publishCaptureJob(
    payload: CaptureProcessingJobPayload,
    traceparent?: string | null,
  ): Promise<void>;
}

export interface CapturePhotoReader {
  read(storageKey: string): Promise<Buffer | null>;
}

export interface CaptureProcessor {
  process(input: {
    job: ClaimedCaptureJob;
    photos: readonly CapturePhotoInput[];
    signal: AbortSignal;
    reportProgress?: (update: CaptureProgressUpdate) => Promise<void>;
  }): Promise<CompletedModelArtifact | void>;
}
