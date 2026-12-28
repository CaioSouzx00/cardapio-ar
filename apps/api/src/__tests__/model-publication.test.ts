import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_REQUIRED_SLOTS,
  type ModelRejectionNextAction,
} from "@cardapio/contracts";
import { createApp } from "../app.js";
import { hashPassword } from "../modules/auth/application/password.js";
import type { CaptureModelArtifact, DishCapture } from "../modules/captures/domain/capture.js";
import {
  sanitizePublicCoverImageUrl,
  type Dish,
  type DishRepository,
} from "../modules/dishes/domain/dish.js";
import type {
  DishModelOverview,
  ModelAuditEntry,
  ModelPublicationRepository,
  PublishModelOutcome,
  RejectModelOutcome,
  UnpublishModelOutcome,
} from "../modules/models/domain/model-publication.js";
import type {
  PublicMenuModelAsset,
  PublicMenuResolution,
  TableRepository,
} from "../modules/tables/domain/table.js";
import { LocalModelStorage } from "../modules/captures/infrastructure/local-model-storage.js";
import { LocalPhotoStorage } from "../modules/captures/infrastructure/local-photo-storage.js";
import { PublicMenuCache } from "../shared/cache/public-menu-cache.js";
import { noopLogger } from "../shared/logging/logger.js";
import {
  DISH_A,
  DISH_B,
  FakeOutboxDispatcher,
  InMemoryAuthRepo,
  InMemoryCaptureRepo,
  loginTestUser,
  RESTAURANT_A,
  RESTAURANT_B,
  TEST_AUTH_KEY,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from "./helpers/capture-fixtures.js";

const DISH_A_2D = "33333333-3333-4333-8333-000000000099";
const TABLE_TOKEN_A = "T".repeat(43);
const TABLE_TOKEN_B = "B".repeat(43);

let testPasswordHash = "";
let tempStorageDir = "";
let tempModelDir = "";

function makeGlbFixture(label: string): { bytes: Buffer; sha256Hex: string } {
  const payload = Buffer.from(`glTF-fixture-${label}`);
  const header = Buffer.from("glTF\x02\x00\x00\x00\x20\x00\x00\x00");
  const bytes = Buffer.concat([header, payload]);
  return {
    bytes,
    sha256Hex: createHash("sha256").update(bytes).digest("hex"),
  };
}

function makeArtifact(input: {
  id: string;
  restaurantId: string;
  dishId: string;
  captureId: string;
  jobId: string;
  artifactVersion: number;
  storageKey: string;
  sha256Hex: string;
  byteSize: number;
  valid: boolean;
}): CaptureModelArtifact {
  return {
    id: input.id,
    restaurantId: input.restaurantId,
    dishId: input.dishId,
    captureId: input.captureId,
    jobId: input.jobId,
    artifactVersion: input.artifactVersion,
    format: "glb",
    storageKey: input.storageKey,
    sha256Hex: input.sha256Hex,
    byteSize: input.byteSize,
    triangleCount: 15_000,
    vertexCount: 8_000,
    textureCount: 1,
    pipelineVersion: "1.0.0",
    engine: "colmap_openmvs",
    engineVersion: "3.11",
    toolVersions: { trimesh: "5.2.6" },
    pipelineConfig: {
      engine: "colmap_openmvs",
      targetMaxBytes: 10 * 1024 * 1024,
      hardMaxBytes: 12 * 1024 * 1024,
      targetTriangles: 35_000,
      maxTextureSizePx: 1024,
      enableKtx2: true,
      enableMeshopt: true,
      timeoutSeconds: 300,
      maxMemoryMb: 2048,
      maxCpuThreads: 4,
    },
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
      ktx2Reason: "fallback",
      meshoptApplied: true,
      meshoptRequested: true,
      meshoptReason: "ok",
    },
    qualityMetrics: {
      byteSize: input.byteSize,
      targetMaxBytes: 10 * 1024 * 1024,
      hardMaxBytes: 12 * 1024 * 1024,
      withinTargetBudget: true,
      qualityToleranceUsed: false,
      qualityProofSummary: null,
      triangleCount: 15_000,
      originalTriangleCount: 45_000,
      vertexCount: 8_000,
      meshCount: 1,
      materialCount: 1,
      textureCount: 1,
      textureMaxResolutionPx: 1024,
      hasUvs: true,
      hasTextures: true,
      componentCountBeforeCleanup: 2,
      componentCountAfterCleanup: 1,
    },
    validationStatus: input.valid ? "passed" : "failed",
    validationReport: {
      valid: input.valid,
      validatorName: "gltf-validator",
      validatorVersion: "2.0.0",
      errorCount: input.valid ? 0 : 1,
      warningCount: 0,
      checks: {
        glbHeaderValid: true,
        jsonChunkValid: input.valid,
        viewerOpenable: input.valid,
        coherentScale: true,
        coherentOrientation: true,
        visibleTexture: input.valid,
        withinSizeBudget: true,
      },
      issues: input.valid ? [] : ["Invalid JSON chunk in GLB"],
    },
    eligibleForPublish: input.valid,
    publishedAt: null,
    reviewStatus: input.valid ? "pending_review" : "not_eligible",
    isCurrentlyPublished: false,
    reviewedAt: null,
    reviewedByEmail: null,
    rejectionReason: null,
    requestedNextAction: null,
    createdAt: new Date("2026-12-27T10:00:00.000Z"),
  };
}

class InMemoryModelTestStore implements ModelPublicationRepository {
  dishes = new Map<string, Dish>();
  menuVersions = new Map<string, number>([
    [RESTAURANT_A, 1],
    [RESTAURANT_B, 1],
  ]);
  tables = new Map<
    string,
    { id: string; restaurantId: string; restaurantName: string; tableName: string; active: boolean }
  >([
    [
      TABLE_TOKEN_A,
      {
        id: "44444444-4444-4444-8444-444444444444",
        restaurantId: RESTAURANT_A,
        restaurantName: "Restaurante A",
        tableName: "Mesa 01",
        active: true,
      },
    ],
    [
      TABLE_TOKEN_B,
      {
        id: "44444444-4444-4444-8444-444444444445",
        restaurantId: RESTAURANT_B,
        restaurantName: "Restaurante B",
        tableName: "Mesa 02",
        active: true,
      },
    ],
  ]);
  auditLogs: ModelAuditEntry[] = [];
  private readonly dishLocks = new Map<string, Promise<void>>();
  private auditSeq = 1;

  constructor(
    private readonly captureRepo: InMemoryCaptureRepo,
    private readonly authRepo: InMemoryAuthRepo,
  ) {
    const now = new Date("2026-12-27T09:00:00.000Z");
    this.dishes.set(DISH_A, {
      id: DISH_A,
      restaurantId: RESTAURANT_A,
      name: "Risoto Trufado",
      description: "Risoto cremoso com cogumelos.",
      priceCents: 7200,
      category: "prato_principal",
      coverImageUrl: "https://cdn.example.com/risoto.jpg",
      active: true,
      publishedModelArtifactId: null,
      publishedModelVersion: null,
      createdAt: now,
      updatedAt: now,
    });
    this.dishes.set(DISH_A_2D, {
      id: DISH_A_2D,
      restaurantId: RESTAURANT_A,
      name: "Tiramisu",
      description: "Sobremesa clássica em 2D.",
      priceCents: 3600,
      category: "sobremesa",
      coverImageUrl: "https://cdn.example.com/tiramisu.jpg",
      active: true,
      publishedModelArtifactId: null,
      publishedModelVersion: null,
      createdAt: now,
      updatedAt: now,
    });
    this.dishes.set(DISH_B, {
      id: DISH_B,
      restaurantId: RESTAURANT_B,
      name: "Prato B",
      description: "De outro restaurante.",
      priceCents: 5000,
      category: "entrada",
      coverImageUrl: null,
      active: true,
      publishedModelArtifactId: null,
      publishedModelVersion: null,
      createdAt: now,
      updatedAt: now,
    });
    this.captureRepo.dishes.set(DISH_A_2D, RESTAURANT_A);
  }

  private async serializeDish<T>(dishId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.dishLocks.get(dishId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.dishLocks.set(dishId, next);
    await prev;
    try {
      // Yield a microtask so concurrent Promise.all requests truly interleave before the lock
      await Promise.resolve();
      return await fn();
    } finally {
      release();
    }
  }

  private allArtifactsForDish(restaurantId: string, dishId: string): CaptureModelArtifact[] {
    const dish = this.dishes.get(dishId);
    const out: CaptureModelArtifact[] = [];
    for (const list of this.captureRepo.artifacts.values()) {
      for (const item of list) {
        if (item.restaurantId === restaurantId && item.dishId === dishId) {
          out.push({
            ...item,
            isCurrentlyPublished: dish?.publishedModelArtifactId === item.id,
          });
        }
      }
    }
    return out.sort((a, b) => b.artifactVersion - a.artifactVersion);
  }

  private buildOverview(restaurantId: string, dishId: string): DishModelOverview | null {
    const dish = this.dishes.get(dishId);
    if (!dish || dish.restaurantId !== restaurantId) return null;
    const artifacts = this.allArtifactsForDish(restaurantId, dishId);
    const published = dish.publishedModelArtifactId
      ? (artifacts.find((a) => a.id === dish.publishedModelArtifactId) ?? null)
      : null;
    return {
      dishId,
      publishedArtifactId: published?.id ?? null,
      publishedArtifactVersion: published?.artifactVersion ?? null,
      artifacts,
      auditLogs: this.auditLogs
        .filter((entry) => entry.restaurantId === restaurantId && entry.dishId === dishId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    };
  }

  private findArtifactRecord(restaurantId: string, dishId: string, artifactId: string) {
    for (const list of this.captureRepo.artifacts.values()) {
      const found = list.find(
        (item) =>
          item.restaurantId === restaurantId && item.dishId === dishId && item.id === artifactId,
      );
      if (found) return found;
    }
    return null;
  }

  private actorEmail(actorUserId: string): string {
    return this.authRepo.users.find((u) => u.id === actorUserId)?.email ?? "unknown@example.test";
  }

  async getDishModelOverview(restaurantId: string, dishId: string) {
    return this.buildOverview(restaurantId, dishId);
  }

  async findArtifactById(restaurantId: string, dishId: string, artifactId: string) {
    const dish = this.dishes.get(dishId);
    const found = this.findArtifactRecord(restaurantId, dishId, artifactId);
    if (!found) return null;
    return { ...found, isCurrentlyPublished: dish?.publishedModelArtifactId === found.id };
  }

  async publishArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
  }): Promise<PublishModelOutcome> {
    return this.serializeDish(input.dishId, async () => {
      const dish = this.dishes.get(input.dishId);
      if (!dish || dish.restaurantId !== input.restaurantId) return { kind: "not_found" };

      const target = this.findArtifactRecord(input.restaurantId, input.dishId, input.artifactId);
      if (!target) return { kind: "not_found" };

      if (!target.eligibleForPublish || target.validationStatus !== "passed") {
        return { kind: "not_validated", validationReport: target.validationReport };
      }

      if (sanitizePublicCoverImageUrl(dish.coverImageUrl) === null) {
        return { kind: "cover_image_required" };
      }

      if (dish.publishedModelArtifactId === target.id) {
        return {
          kind: "published",
          changed: false,
          action: null,
          overview: this.buildOverview(input.restaurantId, input.dishId)!,
        };
      }

      const previousArtifact = dish.publishedModelArtifactId
        ? this.findArtifactRecord(input.restaurantId, input.dishId, dish.publishedModelArtifactId)
        : null;
      const action =
        previousArtifact && target.artifactVersion < previousArtifact.artifactVersion
          ? "rolled_back"
          : "published";

      const now = new Date();
      if (!target.publishedAt) target.publishedAt = now;
      target.reviewStatus = "approved";
      target.reviewedAt = now;
      target.reviewedByEmail = this.actorEmail(input.actorUserId);
      target.rejectionReason = null;
      target.requestedNextAction = null;

      dish.publishedModelArtifactId = target.id;
      dish.publishedModelVersion = target.artifactVersion;
      dish.updatedAt = now;
      this.menuVersions.set(
        input.restaurantId,
        (this.menuVersions.get(input.restaurantId) ?? 1) + 1,
      );

      this.auditLogs.unshift({
        id: `aaaaaaaa-0000-4000-8000-${String(this.auditSeq++).padStart(12, "0")}`,
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: target.id,
        artifactVersion: target.artifactVersion,
        previousArtifactId: previousArtifact?.id ?? null,
        previousArtifactVersion: previousArtifact?.artifactVersion ?? null,
        action,
        actorUserId: input.actorUserId,
        actorEmail: this.actorEmail(input.actorUserId),
        reason: null,
        createdAt: now,
      });

      return {
        kind: "published",
        changed: true,
        action,
        overview: this.buildOverview(input.restaurantId, input.dishId)!,
      };
    });
  }

  async unpublishDishModel(input: {
    restaurantId: string;
    dishId: string;
    actorUserId: string;
  }): Promise<UnpublishModelOutcome> {
    return this.serializeDish(input.dishId, async () => {
      const dish = this.dishes.get(input.dishId);
      if (!dish || dish.restaurantId !== input.restaurantId) return { kind: "not_found" };

      if (dish.publishedModelArtifactId === null) {
        return {
          kind: "unpublished",
          changed: false,
          previousArtifactId: null,
          overview: this.buildOverview(input.restaurantId, input.dishId)!,
        };
      }

      const previousArtifact = this.findArtifactRecord(
        input.restaurantId,
        input.dishId,
        dish.publishedModelArtifactId,
      )!;
      const now = new Date();
      dish.publishedModelArtifactId = null;
      dish.publishedModelVersion = null;
      dish.updatedAt = now;
      this.menuVersions.set(
        input.restaurantId,
        (this.menuVersions.get(input.restaurantId) ?? 1) + 1,
      );

      this.auditLogs.unshift({
        id: `aaaaaaaa-0000-4000-8000-${String(this.auditSeq++).padStart(12, "0")}`,
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: previousArtifact.id,
        artifactVersion: previousArtifact.artifactVersion,
        previousArtifactId: previousArtifact.id,
        previousArtifactVersion: previousArtifact.artifactVersion,
        action: "unpublished",
        actorUserId: input.actorUserId,
        actorEmail: this.actorEmail(input.actorUserId),
        reason: null,
        createdAt: now,
      });

      return {
        kind: "unpublished",
        changed: true,
        previousArtifactId: previousArtifact.id,
        overview: this.buildOverview(input.restaurantId, input.dishId)!,
      };
    });
  }

  async rejectArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
    reason: string;
    nextAction: ModelRejectionNextAction;
  }): Promise<RejectModelOutcome> {
    return this.serializeDish(input.dishId, async () => {
      const dish = this.dishes.get(input.dishId);
      if (!dish || dish.restaurantId !== input.restaurantId) return { kind: "not_found" };

      const target = this.findArtifactRecord(input.restaurantId, input.dishId, input.artifactId);
      if (!target) return { kind: "not_found" };

      let outboxEvent = null;
      if (input.nextAction === "reprocess") {
        const job = this.captureRepo.jobs.get(target.captureId);
        if (job && (job.status === "queued" || job.status === "processing")) {
          return { kind: "processing_in_progress" };
        }
        const reprocessResult = await this.captureRepo.reprocessCapture(
          input.restaurantId,
          input.dishId,
          target.captureId,
        );
        if (reprocessResult.kind === "in_progress") return { kind: "processing_in_progress" };
        if (reprocessResult.kind === "requeued") {
          outboxEvent = reprocessResult.outboxEvent;
        }
      }

      const now = new Date();
      target.reviewStatus = "rejected";
      target.reviewedAt = now;
      target.reviewedByEmail = this.actorEmail(input.actorUserId);
      target.rejectionReason = input.reason;
      target.requestedNextAction = input.nextAction;

      const previousId = dish.publishedModelArtifactId;
      const previousArtifact = previousId
        ? this.findArtifactRecord(input.restaurantId, input.dishId, previousId)
        : null;
      let unpublishedPrevious = false;
      if (dish.publishedModelArtifactId === target.id) {
        unpublishedPrevious = true;
        dish.publishedModelArtifactId = null;
        dish.publishedModelVersion = null;
        dish.updatedAt = now;
        this.menuVersions.set(
          input.restaurantId,
          (this.menuVersions.get(input.restaurantId) ?? 1) + 1,
        );
        this.auditLogs.unshift({
          id: `aaaaaaaa-0000-4000-8000-${String(this.auditSeq++).padStart(12, "0")}`,
          restaurantId: input.restaurantId,
          dishId: input.dishId,
          artifactId: target.id,
          artifactVersion: target.artifactVersion,
          previousArtifactId: target.id,
          previousArtifactVersion: target.artifactVersion,
          action: "unpublished",
          actorUserId: input.actorUserId,
          actorEmail: this.actorEmail(input.actorUserId),
          reason: input.reason,
          createdAt: now,
        });
      }

      this.auditLogs.unshift({
        id: `aaaaaaaa-0000-4000-8000-${String(this.auditSeq++).padStart(12, "0")}`,
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: target.id,
        artifactVersion: target.artifactVersion,
        previousArtifactId: previousArtifact?.id ?? null,
        previousArtifactVersion: previousArtifact?.artifactVersion ?? null,
        action: "rejected",
        actorUserId: input.actorUserId,
        actorEmail: this.actorEmail(input.actorUserId),
        reason: input.reason,
        createdAt: now,
      });

      return {
        kind: "rejected",
        unpublishedPrevious,
        overview: this.buildOverview(input.restaurantId, input.dishId)!,
        outboxEvent,
      };
    });
  }

  asDishRepository(): DishRepository {
    return {
      list: async (restaurantId: string, activeOnly: boolean) =>
        [...this.dishes.values()].filter(
          (d) => d.restaurantId === restaurantId && (!activeOnly || d.active),
        ),
      findById: async (restaurantId: string, id: string) => {
        const d = this.dishes.get(id);
        return d && d.restaurantId === restaurantId ? d : null;
      },
      create: async () => {
        throw new Error("unused");
      },
      update: async (restaurantId: string, id: string, input) => {
        const existing = this.dishes.get(id);
        if (!existing || existing.restaurantId !== restaurantId) return null;
        const updated: Dish = {
          ...existing,
          ...input,
          updatedAt: new Date(),
        };
        this.dishes.set(id, updated);
        this.menuVersions.set(restaurantId, (this.menuVersions.get(restaurantId) ?? 1) + 1);
        return updated;
      },
      deactivate: async () => "not_found" as const,
    };
  }

  asTableRepository(): TableRepository {
    return {
      list: async () => [],
      create: async () => {
        throw new Error("unused");
      },
      setActive: async () => null,
      rotateToken: async () => null,
      resolve: async (token: string): Promise<PublicMenuResolution | null> => {
        const table = this.tables.get(token);
        if (!table || !table.active) return null;
        const restaurantDishes = [...this.dishes.values()].filter(
          (d) => d.restaurantId === table.restaurantId && d.active,
        );
        const maxUpdated = restaurantDishes.reduce(
          (max, d) => (d.updatedAt.getTime() > max ? d.updatedAt.getTime() : max),
          0,
        );
        const menuVer = this.menuVersions.get(table.restaurantId) ?? 1;
        return {
          tableId: table.id,
          restaurantId: table.restaurantId,
          restaurantName: table.restaurantName,
          tableName: table.tableName,
          version: `${new Date(maxUpdated).toISOString()}:v${menuVer}`,
          dishes: restaurantDishes.map((d) => {
            const artifact = d.publishedModelArtifactId
              ? this.findArtifactRecord(d.restaurantId, d.id, d.publishedModelArtifactId)
              : null;
            const publishedModel =
              artifact &&
              artifact.eligibleForPublish &&
              artifact.validationStatus === "passed" &&
              artifact.publishedAt !== null &&
              artifact.reviewStatus !== "rejected"
                ? {
                    artifactId: artifact.id,
                    artifactVersion: artifact.artifactVersion,
                    sha256Hex: artifact.sha256Hex,
                    byteSize: artifact.byteSize,
                    dimensions: artifact.dimensions,
                    url: `/api/public/tables/${encodeURIComponent(token)}/models/${encodeURIComponent(artifact.id)}`,
                  }
                : null;
            return {
              id: d.id,
              name: d.name,
              description: d.description,
              priceCents: d.priceCents,
              category: d.category,
              coverImageUrl: d.coverImageUrl,
              publishedModel,
            };
          }),
        };
      },
      resolveModel: async (
        token: string,
        artifactId: string,
      ): Promise<PublicMenuModelAsset | null> => {
        const table = this.tables.get(token);
        if (!table || !table.active) return null;
        for (const dish of this.dishes.values()) {
          if (
            dish.restaurantId !== table.restaurantId ||
            !dish.active ||
            dish.publishedModelArtifactId === null
          ) {
            continue;
          }
          const artifact = this.findArtifactRecord(table.restaurantId, dish.id, artifactId);
          if (
            artifact &&
            artifact.eligibleForPublish &&
            artifact.validationStatus === "passed" &&
            artifact.publishedAt !== null &&
            artifact.reviewStatus !== "rejected"
          ) {
            return {
              artifactId: artifact.id,
              artifactVersion: artifact.artifactVersion,
              storageKey: artifact.storageKey,
              sha256Hex: artifact.sha256Hex,
              byteSize: artifact.byteSize,
            };
          }
        }
        return null;
      },
    };
  }
}

async function seedSubmittedCaptureWithArtifacts() {
  const captureRepo = new InMemoryCaptureRepo();
  const authRepo = new InMemoryAuthRepo(testPasswordHash);
  const outboxDispatcher = new FakeOutboxDispatcher(captureRepo);
  const store = new InMemoryModelTestStore(captureRepo, authRepo);
  const publicMenuCache = new PublicMenuCache();

  const captureId = "55555555-5555-4555-8555-000000000001";
  const jobId = "77777777-7777-4777-8777-000000000001";
  const now = new Date("2026-12-27T10:00:00.000Z");

  const capture: DishCapture = {
    id: captureId,
    restaurantId: RESTAURANT_A,
    dishId: DISH_A,
    createdByUserId: authRepo.users[0]!.id,
    status: "submitted",
    protocolVersion: "v1",
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
    photos: CAPTURE_REQUIRED_SLOTS.map((slot, index) => ({
      id: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`,
      captureId,
      restaurantId: RESTAURANT_A,
      dishId: DISH_A,
      slotKey: slot.slotKey,
      angleGroup: slot.angleGroup,
      slotIndex: slot.slotIndex,
      targetAngleDeg: slot.targetAngleDeg,
      storageKey: `${slot.slotKey}.jpg`,
      sha256Hex: "a".repeat(64),
      mimeType: "image/jpeg",
      byteSize: 1024,
      width: 1280,
      height: 720,
      orientation: "landscape",
      captureSource: "live_camera",
      locationMetadataStripped: true,
      capturedAt: now,
      createdAt: now,
      updatedAt: now,
    })),
    processingJob: null,
  };
  captureRepo.captures.set(captureId, capture);
  captureRepo.jobs.set(captureId, {
    id: jobId,
    restaurantId: RESTAURANT_A,
    dishId: DISH_A,
    captureId,
    status: "succeeded",
    currentStage: null,
    progressPercent: null,
    progressUpdatedAt: null,
    attemptCount: 1,
    maxAttempts: CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
    workerId: "worker-1",
    queuedAt: now,
    startedAt: now,
    lastHeartbeatAt: now,
    finishedAt: now,
    durationMs: 12_000,
    failureCode: null,
    failureReason: null,
    createdAt: now,
    updatedAt: now,
    modelArtifact: null,
  });
  captureRepo.outbox.set(jobId, {
    id: "88888888-8888-4888-8888-000000000001",
    restaurantId: RESTAURANT_A,
    aggregateId: jobId,
    eventType: CAPTURE_OUTBOX_EVENT_TYPE,
    payload: {
      jobId,
      captureId,
      dishId: DISH_A,
      restaurantId: RESTAURANT_A,
      protocolVersion: "v1",
    },
    attempts: 1,
    maxAttempts: CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
    status: "published",
  });

  const glb1 = makeGlbFixture("v1");
  const glb2 = makeGlbFixture("v2");
  const glbInvalid = makeGlbFixture("invalid");
  const key1 = "99999999-9999-4999-8999-000000000001.glb";
  const key2 = "99999999-9999-4999-8999-000000000002.glb";
  const keyInvalid = "99999999-9999-4999-8999-000000000003.glb";
  await Promise.all([
    writeFile(path.join(tempModelDir, key1), glb1.bytes),
    writeFile(path.join(tempModelDir, key2), glb2.bytes),
    writeFile(path.join(tempModelDir, keyInvalid), glbInvalid.bytes),
  ]);

  const v1 = makeArtifact({
    id: "99999999-9999-4999-8999-000000000001",
    restaurantId: RESTAURANT_A,
    dishId: DISH_A,
    captureId,
    jobId,
    artifactVersion: 1,
    storageKey: key1,
    sha256Hex: glb1.sha256Hex,
    byteSize: glb1.bytes.byteLength,
    valid: true,
  });
  const v2 = makeArtifact({
    id: "99999999-9999-4999-8999-000000000002",
    restaurantId: RESTAURANT_A,
    dishId: DISH_A,
    captureId,
    jobId,
    artifactVersion: 2,
    storageKey: key2,
    sha256Hex: glb2.sha256Hex,
    byteSize: glb2.bytes.byteLength,
    valid: true,
  });
  const invalid = makeArtifact({
    id: "99999999-9999-4999-8999-000000000003",
    restaurantId: RESTAURANT_A,
    dishId: DISH_A,
    captureId,
    jobId,
    artifactVersion: 3,
    storageKey: keyInvalid,
    sha256Hex: glbInvalid.sha256Hex,
    byteSize: glbInvalid.bytes.byteLength,
    valid: false,
  });
  captureRepo.artifacts.set(captureId, [v1, v2, invalid]);

  const app = createApp({
    config: {
      publicAppOrigin: TEST_ORIGIN,
      publicRestaurantId: RESTAURANT_A,
      secureCookies: false,
      authEncryptionKey: TEST_AUTH_KEY,
      trustProxy: false,
    },
    repositories: {
      auth: authRepo,
      dishes: store.asDishRepository(),
      tables: store.asTableRepository(),
      captureRead: captureRepo,
      captureWrite: captureRepo,
      modelPublication: store,
      publicMenuAnalytics: {
        record: async () => true,
        aggregate: async () => [],
        deleteExpired: async () => 0,
      },
    },
    storage: {
      photos: new LocalPhotoStorage(tempStorageDir),
      models: new LocalModelStorage(tempModelDir),
    },
    publicMenuCache,
    outboxDispatcher,
    readiness: {
      checkDatabase: async () => true,
      checkRedis: null,
    },
    logger: noopLogger,
  });

  return {
    app,
    captureRepo,
    store,
    outboxDispatcher,
    publicMenuCache,
    v1,
    v2,
    invalid,
    glb1,
    glb2,
    captureId,
  };
}

before(async () => {
  testPasswordHash = await hashPassword(TEST_PASSWORD);
  tempStorageDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-pub-photo-"));
  tempModelDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-pub-model-"));
});

after(async () => {
  if (tempStorageDir) await rm(tempStorageDir, { recursive: true, force: true });
  if (tempModelDir) await rm(tempModelDir, { recursive: true, force: true });
});

describe("3D model QA review, immutable publishing, rollback, cache invalidation, and audit", () => {
  it("enforces authentication, CSRF origin, input validation, and cross-tenant isolation", async () => {
    const { app, v1 } = await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");
    const cookieB = await loginTestUser(app, "b@example.test");

    const unauthOverview = await app.request(`/admin/dishes/${DISH_A}/models`);
    assert.equal(unauthOverview.status, 401);

    const badOriginPublish = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
      method: "POST",
      headers: { Origin: "https://evil.example", Cookie: cookieA },
    });
    assert.equal(badOriginPublish.status, 403);

    const badUuid = await app.request(`/admin/dishes/not-a-uuid/models`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(badUuid.status, 400);

    const crossTenantList = await app.request(`/admin/dishes/${DISH_A}/models`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(crossTenantList.status, 404);

    const crossTenantPublish = await app.request(
      `/admin/dishes/${DISH_A}/models/${v1.id}/publish`,
      { method: "POST", headers: { Origin: TEST_ORIGIN, Cookie: cookieB } },
    );
    assert.equal(crossTenantPublish.status, 404);

    const badRejectPayload = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/reject`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "x", nextAction: "reprocess", extraField: true }),
    });
    assert.equal(badRejectPayload.status, 400);
  });

  it("blocks publication and serving when GLB failed technical validation", async () => {
    const { app, store, invalid } = await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");

    const failedStream = await app.request(`/admin/dishes/${DISH_A}/models/${invalid.id}`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(failedStream.status, 404);

    const publishRes = await app.request(`/admin/dishes/${DISH_A}/models/${invalid.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(publishRes.status, 422);
    assert.deepEqual(await publishRes.json(), { error: "model_not_validated" });
    assert.equal(store.dishes.get(DISH_A)?.publishedModelArtifactId, null);
    assert.equal(store.auditLogs.length, 0);

    const publicModel = await app.request(`/public/tables/${TABLE_TOKEN_A}/models/${invalid.id}`);
    assert.equal(publicModel.status, 404);
  });

  it("is transactional, idempotent on repeated publish, serializes concurrent publishes, and invalidates public menu cache", async () => {
    const { app, store, v1, v2, glb1 } = await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");

    // Public menu before publish: both dishes in 2D, no 3D models, ETag cached
    const initialMenuRes = await app.request(`/public/tables/${TABLE_TOKEN_A}`);
    assert.equal(initialMenuRes.status, 200);
    const initialEtag = initialMenuRes.headers.get("etag")!;
    const initialMenu = (await initialMenuRes.json()) as {
      dishes: Array<{ id: string; coverImageUrl: string | null; publishedModel: unknown }>;
    };
    assert.equal(initialMenu.dishes.length, 2);
    assert.equal(initialMenu.dishes[0]!.publishedModel, null);
    assert.equal(initialMenu.dishes[1]!.publishedModel, null);
    assert.ok(initialMenu.dishes[0]!.coverImageUrl);

    // Cache hit returns 304 when unchanged
    const cached304 = await app.request(`/public/tables/${TABLE_TOKEN_A}`, {
      headers: { "If-None-Match": initialEtag },
    });
    assert.equal(cached304.status, 304);

    // Repeated/concurrent publish of same v1 is idempotent (only 1 audit entry)
    const [pub1, pub2] = await Promise.all([
      app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
        method: "POST",
        headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
      }),
      app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
        method: "POST",
        headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
      }),
    ]);
    assert.equal(pub1.status, 200);
    assert.equal(pub2.status, 200);
    assert.equal(store.dishes.get(DISH_A)?.publishedModelArtifactId, v1.id);
    assert.equal(store.auditLogs.length, 1);
    assert.equal(store.auditLogs[0]!.action, "published");
    assert.equal(store.auditLogs[0]!.actorEmail, "a@example.test");

    // Old ETag must be invalidated and return fresh 200 with v1 publishedModel while 2D dish stays 2D
    const afterPublishMenuRes = await app.request(`/public/tables/${TABLE_TOKEN_A}`, {
      headers: { "If-None-Match": initialEtag },
    });
    assert.equal(afterPublishMenuRes.status, 200);
    const v1MenuEtag = afterPublishMenuRes.headers.get("etag")!;
    assert.notEqual(v1MenuEtag, initialEtag);

    const afterPublishMenu = (await afterPublishMenuRes.json()) as {
      dishes: Array<{
        id: string;
        coverImageUrl: string | null;
        publishedModel: { artifactId: string; artifactVersion: number; url: string } | null;
      }>;
    };
    const dishA = afterPublishMenu.dishes.find((d) => d.id === DISH_A)!;
    const dish2D = afterPublishMenu.dishes.find((d) => d.id === DISH_A_2D)!;
    assert.equal(dishA.publishedModel?.artifactId, v1.id);
    assert.equal(dishA.publishedModel?.artifactVersion, 1);
    assert.equal(dishA.coverImageUrl, "https://cdn.example.com/risoto.jpg");
    assert.equal(dish2D.publishedModel, null);

    // Public GLB endpoint serves immutable v1 bytes
    const publicGlbV1 = await app.request(`/public/tables/${TABLE_TOKEN_A}/models/${v1.id}`);
    assert.equal(publicGlbV1.status, 200);
    assert.equal(publicGlbV1.headers.get("content-type"), "model/gltf-binary");
    assert.match(publicGlbV1.headers.get("cache-control") ?? "", /immutable/);
    assert.deepEqual(Buffer.from(await publicGlbV1.arrayBuffer()), glb1.bytes);

    // Concurrent conflicting publishes (v1 vs v2) serialize cleanly without corrupting audit/state
    const [raceA, raceB] = await Promise.all([
      app.request(`/admin/dishes/${DISH_A}/models/${v2.id}/publish`, {
        method: "POST",
        headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
      }),
      app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
        method: "POST",
        headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
      }),
    ]);
    assert.equal(raceA.status, 200);
    assert.equal(raceB.status, 200);
    const overviewAfterRace = (await (
      await app.request(`/admin/dishes/${DISH_A}/models`, { headers: { Cookie: cookieA } })
    ).json()) as {
      publishedArtifactId: string | null;
      auditLogs: Array<{ artifactId: string }>;
    };
    assert.equal(overviewAfterRace.publishedArtifactId, overviewAfterRace.auditLogs[0]!.artifactId);
  });

  it("supports version upgrade, rollback, non-breaking cached GLB URLs, and unpublishing", async () => {
    const { app, store, v1, v2, glb1, glb2 } = await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");

    await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });

    // Upgrade to v2
    const upgradeRes = await app.request(`/admin/dishes/${DISH_A}/models/${v2.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(upgradeRes.status, 200);
    const upgradeBody = (await upgradeRes.json()) as {
      publishedArtifactId: string;
      publishedArtifactVersion: number;
    };
    assert.equal(upgradeBody.publishedArtifactId, v2.id);
    assert.equal(upgradeBody.publishedArtifactVersion, 2);

    // Cached v1 URL must NOT break when v2 becomes current!
    const cachedV1DuringV2 = await app.request(`/public/tables/${TABLE_TOKEN_A}/models/${v1.id}`);
    assert.equal(cachedV1DuringV2.status, 200);
    assert.deepEqual(Buffer.from(await cachedV1DuringV2.arrayBuffer()), glb1.bytes);

    const v2Bytes = await app.request(`/public/tables/${TABLE_TOKEN_A}/models/${v2.id}`);
    assert.equal(v2Bytes.status, 200);
    assert.deepEqual(Buffer.from(await v2Bytes.arrayBuffer()), glb2.bytes);

    // Rollback from v2 to v1
    const rollbackRes = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(rollbackRes.status, 200);
    const rollbackBody = (await rollbackRes.json()) as {
      publishedArtifactId: string;
      publishedArtifactVersion: number;
      auditLogs: Array<{
        action: string;
        artifactVersion: number;
        previousArtifactVersion: number | null;
      }>;
    };
    assert.equal(rollbackBody.publishedArtifactId, v1.id);
    assert.equal(rollbackBody.publishedArtifactVersion, 1);
    assert.equal(rollbackBody.auditLogs[0]!.action, "rolled_back");
    assert.equal(rollbackBody.auditLogs[0]!.artifactVersion, 1);
    assert.equal(rollbackBody.auditLogs[0]!.previousArtifactVersion, 2);

    const menuAfterRollback = (await (
      await app.request(`/public/tables/${TABLE_TOKEN_A}`)
    ).json()) as {
      dishes: Array<{ id: string; publishedModel: { artifactVersion: number } | null }>;
    };
    assert.equal(
      menuAfterRollback.dishes.find((d) => d.id === DISH_A)?.publishedModel?.artifactVersion,
      1,
    );

    // Unpublish removes 3D from public menu, blocks public GLB URLs, keeps 2D dish, and is idempotent
    const unpubRes = await app.request(`/admin/dishes/${DISH_A}/models/unpublish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(unpubRes.status, 200);
    const unpubBody = (await unpubRes.json()) as {
      publishedArtifactId: string | null;
      auditLogs: Array<{ action: string }>;
    };
    assert.equal(unpubBody.publishedArtifactId, null);
    assert.equal(unpubBody.auditLogs[0]!.action, "unpublished");
    const countBeforeRepeat = store.auditLogs.length;

    const repeatUnpub = await app.request(`/admin/dishes/${DISH_A}/models/unpublish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(repeatUnpub.status, 200);
    assert.equal(store.auditLogs.length, countBeforeRepeat);

    const menuAfterUnpub = (await (
      await app.request(`/public/tables/${TABLE_TOKEN_A}`)
    ).json()) as {
      dishes: Array<{ id: string; coverImageUrl: string | null; publishedModel: unknown }>;
    };
    const dishAfterUnpub = menuAfterUnpub.dishes.find((d) => d.id === DISH_A)!;
    assert.equal(dishAfterUnpub.publishedModel, null);
    assert.equal(dishAfterUnpub.coverImageUrl, "https://cdn.example.com/risoto.jpg");

    const blockedPublicAfterUnpub = await app.request(
      `/public/tables/${TABLE_TOKEN_A}/models/${v1.id}`,
    );
    assert.equal(blockedPublicAfterUnpub.status, 404);
  });

  it("rejects models with reason, keeps prior published version safe or unpublishes rejected live model, and supports reprocess", async () => {
    const { app, captureRepo, outboxDispatcher, v1, v2, captureId } =
      await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");

    // Publish v1 first
    await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });

    // Reject v2 requesting new capture: v1 stays published, v2 becomes rejected and blocked publicly
    const rejectV2Res = await app.request(`/admin/dishes/${DISH_A}/models/${v2.id}/reject`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Textura borrada na borda", nextAction: "new_capture" }),
    });
    assert.equal(rejectV2Res.status, 200);
    const rejectV2Body = (await rejectV2Res.json()) as {
      publishedArtifactId: string | null;
      artifacts: Array<{ id: string; reviewStatus: string; requestedNextAction: string | null }>;
    };
    assert.equal(rejectV2Body.publishedArtifactId, v1.id);
    const v2Overview = rejectV2Body.artifacts.find((a) => a.id === v2.id)!;
    assert.equal(v2Overview.reviewStatus, "rejected");
    assert.equal(v2Overview.requestedNextAction, "new_capture");

    const rejectedPublicV2 = await app.request(`/public/tables/${TABLE_TOKEN_A}/models/${v2.id}`);
    assert.equal(rejectedPublicV2.status, 404);

    // Rejecting currently published v1 with nextAction=reprocess atomically unpublishes v1 and queues job
    const rejectV1Res = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/reject`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Escala incorreta no salão", nextAction: "reprocess" }),
    });
    assert.equal(rejectV1Res.status, 200);
    const rejectV1Body = (await rejectV1Res.json()) as {
      publishedArtifactId: string | null;
      auditLogs: Array<{ action: string }>;
    };
    assert.equal(rejectV1Body.publishedArtifactId, null);
    assert.equal(rejectV1Body.auditLogs[0]!.action, "rejected");
    assert.equal(rejectV1Body.auditLogs[1]!.action, "unpublished");
    assert.equal(captureRepo.jobs.get(captureId)?.status, "queued");
    assert.equal(outboxDispatcher.dispatched.length, 1);

    // Attempting another reprocess rejection while job is queued returns 409
    const busyReject = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/reject`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Ainda ruim", nextAction: "reprocess" }),
    });
    assert.equal(busyReject.status, 409);
  });

  it("requires a valid public HTTPS cover image to publish or retain a published 3D model", async () => {
    const { app, store, v1 } = await seedSubmittedCaptureWithArtifacts();
    const cookieA = await loginTestUser(app, "a@example.test");
    const dishRecord = store.dishes.get(DISH_A);
    assert.ok(dishRecord);

    for (const invalidCover of [
      null,
      "http://cdn.example.com/inseguro.jpg",
      "https://localhost/interno.jpg",
    ]) {
      dishRecord.coverImageUrl = invalidCover;
      const blockedPublish = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
        method: "POST",
        headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
      });
      assert.equal(blockedPublish.status, 422);
      assert.deepEqual(await blockedPublish.json(), { error: "cover_image_required" });
      assert.equal(dishRecord.publishedModelArtifactId, null);
    }
    assert.equal(store.auditLogs.length, 0);

    dishRecord.coverImageUrl = "https://cdn.example.com/risoto.jpg";
    const allowedPublish = await app.request(`/admin/dishes/${DISH_A}/models/${v1.id}/publish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(allowedPublish.status, 200);
    assert.equal(dishRecord.publishedModelArtifactId, v1.id);

    // Removing coverImageUrl while a 3D model is published must be blocked with 422
    const blockedRemoveCover = await app.request(`/admin/dishes/${DISH_A}`, {
      method: "PUT",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: dishRecord.name,
        description: dishRecord.description,
        priceCents: dishRecord.priceCents,
        category: dishRecord.category,
        coverImageUrl: null,
      }),
    });
    assert.equal(blockedRemoveCover.status, 422);
    assert.deepEqual(await blockedRemoveCover.json(), { error: "cover_image_required" });
    assert.equal(store.dishes.get(DISH_A)?.coverImageUrl, "https://cdn.example.com/risoto.jpg");

    // After unpublishing the 3D model, editing coverImageUrl to null is permitted again
    const unpub = await app.request(`/admin/dishes/${DISH_A}/models/unpublish`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(unpub.status, 200);

    const allowedClearCover = await app.request(`/admin/dishes/${DISH_A}`, {
      method: "PUT",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: dishRecord.name,
        description: dishRecord.description,
        priceCents: dishRecord.priceCents,
        category: dishRecord.category,
        coverImageUrl: null,
      }),
    });
    assert.equal(allowedClearCover.status, 200);
    assert.equal(store.dishes.get(DISH_A)?.coverImageUrl, null);
  });
});
