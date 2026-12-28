import { randomUUID } from "node:crypto";
import {
  CAPTURE_PROTOCOL_RULES,
  evaluateCaptureProtocol,
  parseCaptureSlotKey,
  type CapturePhotoMetadataInput,
  type CaptureValidationResult,
} from "@cardapio/contracts";
import {
  CaptureDomainError,
  type CaptureModelArtifact,
  type CaptureOutboxDispatcher,
  type CaptureProcessingJob,
  type CaptureRepository,
  type DishCapture,
  type DishCapturePhoto,
  type DishProcessingStatus,
  type ModelArtifactStorage,
  type PhotoStorage,
} from "../domain/capture.js";
import { sanitizeAndInspectCaptureImage } from "./image-sanitizer.js";

export class CaptureUseCases {
  constructor(
    private readonly repository: CaptureRepository,
    private readonly storage: PhotoStorage,
    private readonly outboxDispatcher?: CaptureOutboxDispatcher,
    private readonly modelStorage?: ModelArtifactStorage,
  ) {}

  async listByDish(restaurantId: string, dishId: string): Promise<DishCapture[] | null> {
    const exists = await this.repository.dishExists(restaurantId, dishId);
    if (!exists) return null;
    return this.repository.listByDish(restaurantId, dishId);
  }

  async listDishProcessingStatuses(restaurantId: string): Promise<DishProcessingStatus[]> {
    return this.repository.listDishProcessingStatuses(restaurantId);
  }

  async getDishProcessingStatus(
    restaurantId: string,
    dishId: string,
  ): Promise<DishProcessingStatus | null> {
    return this.repository.findDishProcessingStatus(restaurantId, dishId);
  }

  async createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture> {
    const capture = await this.repository.createOrResumeDraft(restaurantId, dishId, userId);
    if (!capture) {
      throw new CaptureDomainError("dish_not_found", "Dish not found for restaurant");
    }
    return capture;
  }

  async saveDraftPhoto(input: {
    restaurantId: string;
    dishId: string;
    captureId: string;
    slotKey: string;
    metadata: CapturePhotoMetadataInput;
    imageBuffer: Buffer;
  }): Promise<DishCapture> {
    const parsedSlot = parseCaptureSlotKey(input.slotKey);
    if (
      !parsedSlot ||
      parsedSlot.angleGroup !== input.metadata.angleGroup ||
      parsedSlot.slotIndex !== input.metadata.slotIndex
    ) {
      throw new CaptureDomainError("slot_mismatch", "Slot key does not match photo metadata");
    }

    const existing = await this.repository.findById(
      input.restaurantId,
      input.dishId,
      input.captureId,
    );
    if (!existing) {
      throw new CaptureDomainError("capture_not_found", "Capture session not found");
    }
    if (existing.status !== "draft") {
      throw new CaptureDomainError("capture_locked", "Submitted capture cannot be modified");
    }

    const alreadyInSlot = existing.photos.some((photo) => photo.slotKey === input.slotKey);
    if (!alreadyInSlot && existing.photos.length >= CAPTURE_PROTOCOL_RULES.maxTotalPhotos) {
      throw new CaptureDomainError("slot_limit_exceeded", "Maximum photos per capture reached");
    }

    const sanitized = sanitizeAndInspectCaptureImage(input.imageBuffer);
    const storageKey = `${randomUUID()}.${sanitized.extension}`;
    await this.storage.save(storageKey, sanitized.buffer);

    let result;
    try {
      result = await this.repository.upsertDraftPhoto({
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        captureId: input.captureId,
        slotKey: input.slotKey,
        angleGroup: parsedSlot.angleGroup,
        slotIndex: parsedSlot.slotIndex,
        targetAngleDeg: input.metadata.targetAngleDeg,
        storageKey,
        sha256Hex: sanitized.sha256Hex,
        mimeType: sanitized.mimeType,
        byteSize: sanitized.byteSize,
        width: sanitized.width,
        height: sanitized.height,
        orientation: sanitized.orientation,
        captureSource: input.metadata.captureSource,
        locationMetadataStripped: sanitized.locationMetadataStripped,
        capturedAt: new Date(input.metadata.capturedAt),
      });
    } catch (error) {
      await this.storage.remove(storageKey).catch(() => undefined);
      throw error;
    }

    if (result.kind !== "saved") {
      await this.storage.remove(storageKey).catch(() => undefined);
      if (result.kind === "not_found")
        throw new CaptureDomainError("capture_not_found", "Capture session not found");
      if (result.kind === "locked")
        throw new CaptureDomainError("capture_locked", "Submitted capture cannot be modified");
      throw new CaptureDomainError("slot_limit_exceeded", "Maximum photos per capture reached");
    }

    if (result.replacedStorageKey && result.replacedStorageKey !== storageKey) {
      await this.storage.remove(result.replacedStorageKey).catch(() => undefined);
    }

    return result.capture;
  }

  async deleteDraftPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    slotKey: string,
  ): Promise<DishCapture> {
    const result = await this.repository.deleteDraftPhoto(restaurantId, dishId, captureId, slotKey);
    if (result.kind === "not_found") {
      throw new CaptureDomainError("capture_not_found", "Capture photo or session not found");
    }
    if (result.kind === "locked") {
      throw new CaptureDomainError("capture_locked", "Submitted capture cannot be modified");
    }
    await this.storage.remove(result.deletedStorageKey).catch(() => undefined);
    return result.capture;
  }

  async submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<DishCapture> {
    const result = await this.repository.submitCapture(restaurantId, dishId, captureId);
    if (result.kind === "not_found") {
      throw new CaptureDomainError("capture_not_found", "Capture session not found");
    }
    if (result.kind === "locked") {
      throw new CaptureDomainError("capture_locked", "Archived capture cannot be submitted");
    }
    if (result.kind === "incomplete") {
      throw new CaptureDomainError(
        "capture_incomplete",
        "Capture set does not satisfy minimum protocol requirements",
        result.validation,
      );
    }

    if (result.outboxEvent && this.outboxDispatcher) {
      try {
        await this.outboxDispatcher.dispatchPendingEvent(result.outboxEvent);
      } catch (error) {
        // Outbox row remains pending in PostgreSQL for the worker relay to recover safely.
        console.warn(
          JSON.stringify({
            event: "capture.outbox_dispatch_deferred",
            restaurantId,
            dishId,
            captureId,
            jobId: result.capture.processingJob?.id ?? null,
            errorType: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      }
    }

    return result.capture;
  }

  async getProcessingJob(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureProcessingJob | null> {
    return this.repository.findProcessingJob(restaurantId, dishId, captureId);
  }

  async reprocessCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<DishCapture> {
    const result = await this.repository.reprocessCapture(restaurantId, dishId, captureId);
    if (result.kind === "not_found") {
      throw new CaptureDomainError("capture_not_found", "Capture session not found");
    }
    if (result.kind === "not_submitted") {
      throw new CaptureDomainError(
        "capture_not_submitted",
        "Capture must be submitted before reprocessing",
      );
    }
    if (result.kind === "in_progress") {
      throw new CaptureDomainError(
        "processing_in_progress",
        "Capture processing is already queued or running",
      );
    }

    if (this.outboxDispatcher) {
      try {
        await this.outboxDispatcher.dispatchPendingEvent(result.outboxEvent);
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: "capture.reprocess_dispatch_deferred",
            restaurantId,
            dishId,
            captureId,
            jobId: result.capture.processingJob?.id ?? null,
            errorType: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      }
    }

    return result.capture;
  }

  async readModelArtifactContent(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<{ artifact: CaptureModelArtifact; content: Buffer } | null> {
    if (!this.modelStorage) return null;
    const artifact = await this.repository.findModelArtifact(restaurantId, dishId, captureId);
    if (!artifact || artifact.validationStatus !== "passed") return null;
    const content = await this.modelStorage.read(artifact.storageKey);
    if (!content) return null;
    return { artifact, content };
  }

  async readPhotoContent(
    restaurantId: string,
    dishId: string,
    captureId: string,
    photoId: string,
  ): Promise<{ photo: DishCapturePhoto; content: Buffer } | null> {
    const photo = await this.repository.findPhoto(restaurantId, dishId, captureId, photoId);
    if (!photo) return null;
    const content = await this.storage.read(photo.storageKey);
    if (!content) return null;
    return { photo, content };
  }
}

export function validateCaptureForPersistence(capture: DishCapture): CaptureValidationResult {
  return evaluateCaptureProtocol(
    capture.photos.map((photo) => ({
      slotKey: photo.slotKey,
      angleGroup: photo.angleGroup,
      width: photo.width,
      height: photo.height,
    })),
  );
}
