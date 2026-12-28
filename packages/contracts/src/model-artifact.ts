import { z } from "zod";
import { CAPTURE_PROTOCOL_VERSION, captureAngleGroups } from "./capture-protocol.js";

export const MODEL_PIPELINE_VERSION = "1.0.0" as const;
export const MODEL_ARTIFACT_FORMAT = "glb" as const;
export const MODEL_TARGET_MAX_BYTE_SIZE = 10 * 1024 * 1024;
export const MODEL_TOLERANCE_BYTE_SIZE = 2 * 1024 * 1024;
export const MODEL_HARD_MAX_BYTE_SIZE = MODEL_TARGET_MAX_BYTE_SIZE + MODEL_TOLERANCE_BYTE_SIZE;

export const photogrammetryEngineIds = [
  "colmap_openmvs",
  "meshroom",
  "external_command",
  "test_fixture",
] as const;
export type PhotogrammetryEngineId = (typeof photogrammetryEngineIds)[number];
export const photogrammetryEngineIdSchema = z.enum(photogrammetryEngineIds);

export const modelValidationStatuses = ["passed", "failed"] as const;
export type ModelValidationStatus = (typeof modelValidationStatuses)[number];
export const modelValidationStatusSchema = z.enum(modelValidationStatuses);

export const modelReviewStatuses = [
  "pending_review",
  "approved",
  "rejected",
  "not_eligible",
] as const;
export type ModelReviewStatus = (typeof modelReviewStatuses)[number];
export const modelReviewStatusSchema = z.enum(modelReviewStatuses);

export const modelRejectionNextActions = ["reprocess", "new_capture"] as const;
export type ModelRejectionNextAction = (typeof modelRejectionNextActions)[number];
export const modelRejectionNextActionSchema = z.enum(modelRejectionNextActions);

export const modelAuditActions = ["published", "unpublished", "rolled_back", "rejected"] as const;
export type ModelAuditAction = (typeof modelAuditActions)[number];
export const modelAuditActionSchema = z.enum(modelAuditActions);

export const rejectModelRequestSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
    nextAction: modelRejectionNextActionSchema,
  })
  .strict();
export type RejectModelRequest = z.infer<typeof rejectModelRequestSchema>;

export const toolVersionsRecordSchema = z.record(
  z.string().min(1).max(64),
  z.string().min(1).max(128),
);

export const modelDimensionsSchema = z
  .object({
    widthMeters: z.number().finite().positive(),
    heightMeters: z.number().finite().positive(),
    depthMeters: z.number().finite().positive(),
    min: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    max: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    centeredBaseAtOrigin: z.boolean(),
  })
  .strict();
export type ModelDimensions = z.infer<typeof modelDimensionsSchema>;

export const modelCompressionSchema = z
  .object({
    ktx2Applied: z.boolean(),
    ktx2Requested: z.boolean(),
    ktx2Reason: z.string().min(1).max(200),
    meshoptApplied: z.boolean(),
    meshoptRequested: z.boolean(),
    meshoptReason: z.string().min(1).max(200),
  })
  .strict();
export type ModelCompressionInfo = z.infer<typeof modelCompressionSchema>;

export const modelQualityMetricsSchema = z
  .object({
    byteSize: z.number().int().positive(),
    targetMaxBytes: z.number().int().positive(),
    hardMaxBytes: z.number().int().positive(),
    withinTargetBudget: z.boolean(),
    qualityToleranceUsed: z.boolean(),
    qualityProofSummary: z.string().max(400).nullable(),
    triangleCount: z.number().int().positive(),
    originalTriangleCount: z.number().int().positive(),
    vertexCount: z.number().int().positive(),
    meshCount: z.number().int().positive(),
    materialCount: z.number().int().positive(),
    textureCount: z.number().int().min(0),
    textureMaxResolutionPx: z.number().int().min(0),
    hasUvs: z.boolean(),
    hasTextures: z.boolean(),
    componentCountBeforeCleanup: z.number().int().positive(),
    componentCountAfterCleanup: z.number().int().positive(),
  })
  .strict();
export type ModelQualityMetrics = z.infer<typeof modelQualityMetricsSchema>;

export const modelValidationReportSchema = z
  .object({
    valid: z.boolean(),
    validatorName: z.string().min(1).max(64),
    validatorVersion: z.string().min(1).max(64),
    errorCount: z.number().int().min(0),
    warningCount: z.number().int().min(0),
    checks: z
      .object({
        glbHeaderValid: z.boolean(),
        jsonChunkValid: z.boolean(),
        viewerOpenable: z.boolean(),
        coherentScale: z.boolean(),
        coherentOrientation: z.boolean(),
        visibleTexture: z.boolean(),
        withinSizeBudget: z.boolean(),
      })
      .strict(),
    issues: z.array(z.string().max(300)).max(50),
  })
  .strict();
export type ModelValidationReport = z.infer<typeof modelValidationReportSchema>;

export const pipelineConfigSnapshotSchema = z
  .object({
    engine: photogrammetryEngineIdSchema,
    targetMaxBytes: z.number().int().positive(),
    hardMaxBytes: z.number().int().positive(),
    targetTriangles: z.number().int().min(500).max(250_000),
    maxTextureSizePx: z.number().int().min(256).max(4096),
    enableKtx2: z.boolean(),
    enableMeshopt: z.boolean(),
    timeoutSeconds: z.number().int().min(1).max(7_200),
    maxMemoryMb: z.number().int().min(64).max(65_536),
    maxCpuThreads: z.number().int().min(1).max(64),
  })
  .strict();
export type PipelineConfigSnapshot = z.infer<typeof pipelineConfigSnapshotSchema>;

export const pythonWorkerInputPhotoSchema = z
  .object({
    slotKey: z.string().min(1).max(32),
    angleGroup: z.enum(captureAngleGroups),
    storageKey: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/),
    sha256Hex: z.string().regex(/^[0-9a-f]{64}$/),
    byteSize: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();
export type PythonWorkerInputPhoto = z.infer<typeof pythonWorkerInputPhotoSchema>;

export const pythonWorkerInputManifestSchema = z
  .object({
    jobId: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    restaurantId: z.string().uuid(),
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION),
    artifactVersion: z.number().int().min(1),
    photoStorageDir: z.string().min(1),
    artifactOutputPath: z.string().min(1),
    tempWorkRoot: z.string().min(1),
    photos: z.array(pythonWorkerInputPhotoSchema).min(1).max(36),
    pipelineConfig: pipelineConfigSnapshotSchema,
    glbToolsCommand: z.array(z.string().min(1)).nullable(),
  })
  .strict();
export type PythonWorkerInputManifest = z.infer<typeof pythonWorkerInputManifestSchema>;

const pythonWorkerSuccessSchema = z
  .object({
    status: z.literal("succeeded"),
    pipelineVersion: z.string().min(1).max(64),
    engine: photogrammetryEngineIdSchema,
    engineVersion: z.string().min(1).max(128),
    toolVersions: z.record(z.string().min(1).max(64), z.string().min(1).max(128)),
    pipelineConfig: pipelineConfigSnapshotSchema,
    durationMs: z.number().int().min(0),
    stageDurationsMs: z.record(z.string().min(1).max(64), z.number().int().min(0)),
    artifactPath: z.string().min(1),
    sha256Hex: z.string().regex(/^[0-9a-f]{64}$/),
    dimensions: modelDimensionsSchema,
    compression: modelCompressionSchema,
    qualityMetrics: modelQualityMetricsSchema,
    validationReport: modelValidationReportSchema,
    eligibleForPublish: z.boolean(),
  })
  .strict();

const pythonWorkerFailureSchema = z
  .object({
    status: z.literal("failed"),
    pipelineVersion: z.string().min(1).max(64),
    engine: photogrammetryEngineIdSchema,
    engineVersion: z.string().min(1).max(128),
    toolVersions: z.record(z.string().min(1).max(64), z.string().min(1).max(128)),
    pipelineConfig: pipelineConfigSnapshotSchema,
    durationMs: z.number().int().min(0),
    stageDurationsMs: z.record(z.string().min(1).max(64), z.number().int().min(0)),
    stage: z.string().min(1).max(64),
    failureCode: z.string().min(1).max(64),
    failureReason: z.string().min(1).max(500),
    retryable: z.boolean(),
    validationReport: modelValidationReportSchema.nullable(),
  })
  .strict();

export const pythonWorkerOutputManifestSchema = z.discriminatedUnion("status", [
  pythonWorkerSuccessSchema,
  pythonWorkerFailureSchema,
]);
export type PythonWorkerOutputManifest = z.infer<typeof pythonWorkerOutputManifestSchema>;

export const captureModelArtifactDtoSchema = z
  .object({
    id: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    jobId: z.string().uuid(),
    artifactVersion: z.number().int().min(1),
    format: z.literal(MODEL_ARTIFACT_FORMAT),
    sha256Hex: z.string().regex(/^[0-9a-f]{64}$/),
    byteSize: z.number().int().positive(),
    triangleCount: z.number().int().positive(),
    vertexCount: z.number().int().positive(),
    textureCount: z.number().int().min(0),
    pipelineVersion: z.string().min(1).max(64),
    engine: z.string().min(1).max(64),
    engineVersion: z.string().min(1).max(128),
    toolVersions: z.record(z.string(), z.string()),
    dimensions: modelDimensionsSchema,
    compression: modelCompressionSchema,
    qualityMetrics: modelQualityMetricsSchema,
    validationStatus: modelValidationStatusSchema,
    validationReport: modelValidationReportSchema,
    eligibleForPublish: z.boolean(),
    publishedAt: z.string().datetime().nullable(),
    reviewStatus: modelReviewStatusSchema,
    isCurrentlyPublished: z.boolean(),
    reviewedAt: z.string().datetime().nullable(),
    reviewedByEmail: z.string().email().nullable(),
    rejectionReason: z.string().nullable(),
    requestedNextAction: modelRejectionNextActionSchema.nullable(),
    downloadUrl: z.string().min(1).max(512),
    createdAt: z.string().datetime(),
  })
  .strict();
export type CaptureModelArtifactDto = z.infer<typeof captureModelArtifactDtoSchema>;

export const modelAuditEntryDtoSchema = z
  .object({
    id: z.string().uuid(),
    dishId: z.string().uuid(),
    artifactId: z.string().uuid(),
    artifactVersion: z.number().int().min(1),
    previousArtifactId: z.string().uuid().nullable(),
    previousArtifactVersion: z.number().int().min(1).nullable(),
    action: modelAuditActionSchema,
    actorUserId: z.string().uuid(),
    actorEmail: z.string().email(),
    reason: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type ModelAuditEntryDto = z.infer<typeof modelAuditEntryDtoSchema>;

export const dishModelOverviewDtoSchema = z
  .object({
    dishId: z.string().uuid(),
    publishedArtifactId: z.string().uuid().nullable(),
    publishedArtifactVersion: z.number().int().min(1).nullable(),
    artifacts: z.array(captureModelArtifactDtoSchema),
    auditLogs: z.array(modelAuditEntryDtoSchema),
  })
  .strict();
export type DishModelOverviewDto = z.infer<typeof dishModelOverviewDtoSchema>;

export const publicDishModelDtoSchema = z
  .object({
    artifactId: z.string().uuid(),
    artifactVersion: z.number().int().min(1),
    sha256Hex: z.string().regex(/^[0-9a-f]{64}$/),
    byteSize: z.number().int().positive(),
    dimensions: modelDimensionsSchema,
    url: z.string().min(1).max(512),
  })
  .strict();
export type PublicDishModelDto = z.infer<typeof publicDishModelDtoSchema>;
