import { vi } from "vitest";
import {
  CAPTURE_REQUIRED_SLOTS,
  describeCaptureJobPresentation,
  type CaptureModelArtifactDto,
  type CaptureProcessingJobDto,
  type CaptureProcessingStage,
  type CaptureProcessingStatus,
  type CaptureSessionDto,
  type DishDto,
  type DishModelOverviewDto,
  type DishProcessingStatusDto,
} from "@cardapio/contracts";
import type { CaptureClientApi } from "../services/capture-client";
import type {
  CaptureDraftRecord,
  CaptureDraftStore,
  LocalDraftPhoto,
} from "../services/draft-storage";

export const TEST_DISH: DishDto = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Risoto de Cogumelos",
  description: "Arroz arbóreo cremoso com cogumelos frescos.",
  priceCents: 6800,
  category: "prato_principal",
  coverImageUrl: null,
  active: true,
  publishedModelArtifactId: null,
  publishedModelVersion: null,
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
};

export function makeModelArtifactDto(
  overrides: Partial<CaptureModelArtifactDto> = {},
): CaptureModelArtifactDto {
  const dishId = overrides.dishId ?? TEST_DISH.id;
  const id = overrides.id ?? "99999999-9999-4999-8999-000000000001";
  return {
    id,
    captureId: "55555555-5555-4555-8555-000000000001",
    dishId,
    jobId: "77777777-7777-4777-8777-000000000001",
    artifactVersion: 1,
    format: "glb",
    sha256Hex: "a".repeat(64),
    byteSize: 2_500_000,
    triangleCount: 18_400,
    vertexCount: 9_600,
    textureCount: 1,
    pipelineVersion: "1.0.0",
    engine: "colmap_openmvs",
    engineVersion: "colmap-3.11",
    toolVersions: { trimesh: "5.2.6" },
    dimensions: {
      widthMeters: 0.28,
      heightMeters: 0.09,
      depthMeters: 0.28,
      min: [-0.14, 0, -0.14],
      max: [0.14, 0.09, 0.14],
      centeredBaseAtOrigin: true,
    },
    compression: {
      ktx2Applied: false,
      ktx2Requested: true,
      ktx2Reason: "ktx_cli_unavailable_fallback_png",
      meshoptApplied: true,
      meshoptRequested: true,
      meshoptReason: "meshopt_validated_with_decoder",
    },
    qualityMetrics: {
      byteSize: 2_500_000,
      targetMaxBytes: 10 * 1024 * 1024,
      hardMaxBytes: 12 * 1024 * 1024,
      withinTargetBudget: true,
      qualityToleranceUsed: false,
      qualityProofSummary: null,
      triangleCount: 18_400,
      originalTriangleCount: 64_000,
      vertexCount: 9_600,
      meshCount: 1,
      materialCount: 1,
      textureCount: 1,
      textureMaxResolutionPx: 1024,
      hasUvs: true,
      hasTextures: true,
      componentCountBeforeCleanup: 3,
      componentCountAfterCleanup: 1,
    },
    validationStatus: "passed",
    validationReport: {
      valid: true,
      validatorName: "gltf-validator",
      validatorVersion: "2.0.0",
      errorCount: 0,
      warningCount: 0,
      checks: {
        glbHeaderValid: true,
        jsonChunkValid: true,
        viewerOpenable: true,
        coherentScale: true,
        coherentOrientation: true,
        visibleTexture: true,
        withinSizeBudget: true,
      },
      issues: [],
    },
    eligibleForPublish: true,
    publishedAt: null,
    reviewStatus: "pending_review",
    isCurrentlyPublished: false,
    reviewedAt: null,
    reviewedByEmail: null,
    rejectionReason: null,
    requestedNextAction: null,
    downloadUrl: `/api/admin/dishes/${dishId}/models/${id}`,
    createdAt: "2026-12-25T12:10:15.000Z",
    ...overrides,
  };
}

export function makeDishModelOverviewDto(
  overrides: Partial<DishModelOverviewDto> = {},
): DishModelOverviewDto {
  return {
    dishId: TEST_DISH.id,
    publishedArtifactId: null,
    publishedArtifactVersion: null,
    artifacts: [],
    auditLogs: [],
    ...overrides,
  };
}

export class MemoryDraftStore implements CaptureDraftStore {
  record: CaptureDraftRecord | null = null;
  removed = false;

  async load(dishId: string) {
    return this.record && this.record.dishId === dishId ? this.record : null;
  }
  async save(draft: CaptureDraftRecord) {
    this.record = draft;
  }
  async remove() {
    this.record = null;
    this.removed = true;
  }
}

export function makeDraftPhoto(slotKey: string, width = 1280, height = 720): LocalDraftPhoto {
  const separator = slotKey.lastIndexOf("_");
  const angleGroup = slotKey.slice(0, separator) as LocalDraftPhoto["metadata"]["angleGroup"];
  const slotIndex = Number(slotKey.slice(separator + 1));
  return {
    slotKey,
    blob: new Blob(["fake-jpeg"], { type: "image/jpeg" }),
    mimeType: "image/jpeg",
    byteSize: 9,
    width,
    height,
    metadata: {
      angleGroup,
      slotIndex,
      targetAngleDeg: 0,
      capturedAt: new Date().toISOString(),
      captureSource: "live_camera",
      clientWidth: width,
      clientHeight: height,
      orientation: width >= height ? "landscape" : "portrait",
    },
  };
}

export function makeProcessingJobDto(
  overrides: Partial<CaptureProcessingJobDto> & { status?: CaptureProcessingStatus } = {},
): CaptureProcessingJobDto {
  const status: CaptureProcessingStatus = overrides.status ?? "queued";
  const currentStage: CaptureProcessingStage | null = overrides.currentStage ?? null;
  const modelArtifact = overrides.modelArtifact ?? null;
  const presentation = describeCaptureJobPresentation({
    status,
    failureCode: overrides.failureCode ?? null,
    failureReason: overrides.failureReason ?? null,
    currentStage,
    hasModelArtifact: modelArtifact !== null,
  });

  return {
    id: "77777777-7777-4777-8777-000000000001",
    captureId: "55555555-5555-4555-8555-000000000001",
    dishId: TEST_DISH.id,
    status,
    statusLabel: presentation.statusLabel,
    statusMessage: presentation.statusMessage,
    nextAction: presentation.nextAction,
    nextStepMessage: presentation.nextStepMessage,
    currentStage,
    currentStageLabel: presentation.currentStageLabel,
    progressPercent: status === "processing" ? (overrides.progressPercent ?? null) : null,
    progressUpdatedAt: status === "processing" ? (overrides.progressUpdatedAt ?? null) : null,
    attemptCount: 0,
    maxAttempts: 5,
    queuedAt: "2026-12-25T12:10:00.000Z",
    startedAt: null,
    lastHeartbeatAt: null,
    finishedAt: null,
    durationMs: null,
    failureCode: null,
    updatedAt: "2026-12-25T12:10:00.000Z",
    modelArtifact,
    ...overrides,
    failureReason: presentation.failureReason ?? overrides.failureReason ?? null,
  };
}

export function createFakeCaptureApi(): CaptureClientApi {
  const baseSession: CaptureSessionDto = {
    id: "55555555-5555-4555-8555-000000000001",
    dishId: TEST_DISH.id,
    status: "draft",
    protocolVersion: "v1",
    createdAt: "2026-12-25T12:00:00.000Z",
    updatedAt: "2026-12-25T12:00:00.000Z",
    submittedAt: null,
    photos: [],
    validation: {
      complete: false,
      totalCaptured: 0,
      minTotalPhotos: 20,
      maxTotalPhotos: 36,
      missingRequiredSlots: CAPTURE_REQUIRED_SLOTS.map((s) => s.slotKey),
      invalidResolutionSlots: [],
      exceedsMaxPhotos: false,
      groupProgress: {
        ring_low: { captured: 0, required: 12, missingSlots: [] },
        ring_high: { captured: 0, required: 6, missingSlots: [] },
        top: { captured: 0, required: 2, missingSlots: [] },
      },
    },
    processingJob: null,
  };

  const queuedJob = makeProcessingJobDto({ status: "queued" });
  const emptyDishStatus: DishProcessingStatusDto = {
    dishId: TEST_DISH.id,
    latestCaptureId: null,
    captureStatus: null,
    photoCount: 0,
    processingJob: null,
  };

  return {
    listDishCaptures: vi.fn(async () => []),
    listDishProcessingStatuses: vi.fn(async () => []),
    getDishProcessingStatus: vi.fn(async () => emptyDishStatus),
    createOrResumeServerCapture: vi.fn(async () => baseSession),
    uploadCapturePhotoSlot: vi.fn(async () => baseSession),
    deleteCapturePhotoSlot: vi.fn(async () => baseSession),
    submitServerCapture: vi.fn(
      async (): Promise<CaptureSessionDto> => ({
        ...baseSession,
        status: "submitted",
        submittedAt: "2026-12-25T12:10:00.000Z",
        processingJob: queuedJob,
        photos: CAPTURE_REQUIRED_SLOTS.map((slot, index) => ({
          id: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`,
          slotKey: slot.slotKey,
          angleGroup: slot.angleGroup,
          slotIndex: slot.slotIndex,
          targetAngleDeg: slot.targetAngleDeg,
          mimeType: "image/jpeg" as const,
          byteSize: 1024,
          width: 1280,
          height: 720,
          orientation: "landscape" as const,
          captureSource: "live_camera" as const,
          locationMetadataStripped: true,
          capturedAt: "2026-12-25T12:05:00.000Z",
          createdAt: "2026-12-25T12:05:00.000Z",
        })),
      }),
    ),
    getCaptureProcessingJob: vi.fn(async () => queuedJob),
    reprocessCapture: vi.fn(
      async (): Promise<CaptureSessionDto> => ({
        ...baseSession,
        status: "submitted",
        submittedAt: "2026-12-25T12:10:00.000Z",
        processingJob: queuedJob,
      }),
    ),
  };
}

export function mockCameraEnvironment(options?: {
  streamWidth?: number;
  streamHeight?: number;
  denyPermission?: boolean;
}) {
  const track = {
    stop: vi.fn(),
    onended: null as (() => void) | null,
    getSettings: () => ({
      width: options?.streamWidth ?? 1920,
      height: options?.streamHeight ?? 1080,
    }),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  const getUserMedia = options?.denyPermission
    ? vi.fn(async () => {
        throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
      })
    : vi.fn(async () => stream);

  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  Object.defineProperty(HTMLMediaElement.prototype, "play", {
    value: vi.fn(async () => undefined),
    configurable: true,
  });
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
    get: () => options?.streamWidth ?? 1920,
    configurable: true,
  });
  Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", {
    get: () => options?.streamHeight ?? 1080,
    configurable: true,
  });

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
    cb(new Blob(["captured-jpeg"], { type: "image/jpeg" })),
  );
  Object.defineProperty(globalThis, "createImageBitmap", {
    value: vi.fn(async () => ({
      width: options?.streamWidth ?? 1920,
      height: options?.streamHeight ?? 1080,
      close: vi.fn(),
    })),
    configurable: true,
  });

  if (typeof URL.createObjectURL === "function")
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:mock");
  else
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:mock"),
      configurable: true,
    });

  if (typeof URL.revokeObjectURL === "function")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  else Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });

  return { getUserMedia };
}
