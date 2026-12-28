import { randomUUID } from "node:crypto";
import {
  CAPTURE_PROTOCOL_RULES,
  parseCaptureSlotKey,
  type CapturePhotoMetadataInput,
  type CaptureValidationResult,
} from "@cardapio/contracts";
import {
  CaptureDomainError,
  type CaptureOutboxDispatcher,
  type CaptureOutboxEvent,
  type CaptureReadRepository,
  type CaptureWriteRepository,
  type DishCapture,
  type PhotoStorage,
} from "../domain/capture.js";
import type { Logger } from "../../../shared/logging/logger.js";
import { sanitizeAndInspectCaptureImage } from "./image-sanitizer.js";

type FailureResult =
  | { kind: "not_found" }
  | { kind: "locked" }
  | { kind: "limit_exceeded" }
  | { kind: "incomplete"; validation: CaptureValidationResult }
  | { kind: "not_submitted" }
  | { kind: "in_progress" };

export class CaptureUseCases {
  constructor(
    private readonly readRepository: CaptureReadRepository,
    private readonly writeRepository: CaptureWriteRepository,
    private readonly storage: PhotoStorage,
    private readonly outboxDispatcher: CaptureOutboxDispatcher | null,
    private readonly logger: Logger,
  ) {}

  private toDomainError(
    failure: FailureResult,
    options?: { notFoundMessage?: string; lockedMessage?: string },
  ): CaptureDomainError {
    switch (failure.kind) {
      case "not_found":
        return new CaptureDomainError(
          "capture_not_found",
          options?.notFoundMessage ?? "Capture session not found",
        );
      case "locked":
        return new CaptureDomainError(
          "capture_locked",
          options?.lockedMessage ?? "Submitted capture cannot be modified",
        );
      case "limit_exceeded":
        return new CaptureDomainError("slot_limit_exceeded", "Maximum photos per capture reached");
      case "incomplete":
        return new CaptureDomainError(
          "capture_incomplete",
          "Capture set does not satisfy minimum protocol requirements",
          failure.validation,
        );
      case "not_submitted":
        return new CaptureDomainError(
          "capture_not_submitted",
          "Capture must be submitted before reprocessing",
        );
      case "in_progress":
        return new CaptureDomainError(
          "processing_in_progress",
          "Capture processing is already queued or running",
        );
    }
  }

  private async dispatchOutboxSafely(
    event: CaptureOutboxEvent | null,
    logContext: {
      eventName: "capture.outbox_dispatch_deferred" | "capture.reprocess_dispatch_deferred";
      restaurantId: string;
      dishId: string;
      captureId: string;
      jobId: string | null;
    },
  ): Promise<void> {
    if (!event || !this.outboxDispatcher) return;
    try {
      await this.outboxDispatcher.dispatchPendingEvent(event);
    } catch (error) {
      // Outbox row remains pending in PostgreSQL for the worker relay to recover safely.
      this.logger.warn(logContext.eventName, {
        restaurantId: logContext.restaurantId,
        dishId: logContext.dishId,
        captureId: logContext.captureId,
        jobId: logContext.jobId,
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  async createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture> {
    const capture = await this.writeRepository.createOrResumeDraft(restaurantId, dishId, userId);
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

    const existing = await this.readRepository.findById(
      input.restaurantId,
      input.dishId,
      input.captureId,
    );
    if (!existing) {
      throw this.toDomainError({ kind: "not_found" });
    }
    if (existing.status !== "draft") {
      throw this.toDomainError({ kind: "locked" });
    }

    const alreadyInSlot = existing.photos.some((photo) => photo.slotKey === input.slotKey);
    if (!alreadyInSlot && existing.photos.length >= CAPTURE_PROTOCOL_RULES.maxTotalPhotos) {
      throw this.toDomainError({ kind: "limit_exceeded" });
    }

    const sanitized = sanitizeAndInspectCaptureImage(input.imageBuffer);
    const storageKey = `${randomUUID()}.${sanitized.extension}`;
    await this.storage.save(storageKey, sanitized.buffer);

    let result;
    try {
      result = await this.writeRepository.upsertDraftPhoto({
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
      throw this.toDomainError(result);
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
    const result = await this.writeRepository.deleteDraftPhoto(
      restaurantId,
      dishId,
      captureId,
      slotKey,
    );
    if (result.kind !== "deleted") {
      throw this.toDomainError(result, {
        notFoundMessage: "Capture photo or session not found",
      });
    }
    await this.storage.remove(result.deletedStorageKey).catch(() => undefined);
    return result.capture;
  }

  async submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<DishCapture> {
    const result = await this.writeRepository.submitCapture(restaurantId, dishId, captureId);
    if (result.kind !== "submitted") {
      throw this.toDomainError(result, {
        lockedMessage: "Archived capture cannot be submitted",
      });
    }

    await this.dispatchOutboxSafely(result.outboxEvent, {
      eventName: "capture.outbox_dispatch_deferred",
      restaurantId,
      dishId,
      captureId,
      jobId: result.capture.processingJob?.id ?? null,
    });

    return result.capture;
  }

  async reprocessCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<DishCapture> {
    const result = await this.writeRepository.reprocessCapture(restaurantId, dishId, captureId);
    if (result.kind !== "requeued") {
      throw this.toDomainError(result);
    }

    await this.dispatchOutboxSafely(result.outboxEvent, {
      eventName: "capture.reprocess_dispatch_deferred",
      restaurantId,
      dishId,
      captureId,
      jobId: result.capture.processingJob?.id ?? null,
    });

    return result.capture;
  }
}
