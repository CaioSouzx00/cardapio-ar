import type { ModelRejectionNextAction } from "@cardapio/contracts";
import type {
  CaptureModelArtifact,
  CaptureOutboxDispatcher,
  ModelArtifactStorage,
} from "../../captures/index.js";
import type { MenuCacheInvalidator } from "../../../shared/cache/menu-cache.js";
import {
  ModelPublicationDomainError,
  type DishModelOverview,
  type ModelPublicationRepository,
  type PublishModelOutcome,
  type RejectModelOutcome,
  type UnpublishModelOutcome,
} from "../domain/model-publication.js";
import type { Logger } from "../../../shared/logging/logger.js";

export class ModelPublicationUseCases {
  constructor(
    private readonly repository: ModelPublicationRepository,
    private readonly modelStorage: ModelArtifactStorage,
    private readonly menuCacheInvalidator: MenuCacheInvalidator,
    private readonly outboxDispatcher: CaptureOutboxDispatcher | null,
    private readonly logger: Logger,
  ) {}

  async getDishModels(restaurantId: string, dishId: string): Promise<DishModelOverview | null> {
    return this.repository.getDishModelOverview(restaurantId, dishId);
  }

  async readModelArtifactContent(
    restaurantId: string,
    dishId: string,
    artifactId: string,
  ): Promise<{ artifact: CaptureModelArtifact; content: Buffer } | null> {
    const artifact = await this.repository.findArtifactById(restaurantId, dishId, artifactId);
    if (!artifact || artifact.validationStatus !== "passed") return null;
    const content = await this.modelStorage.read(artifact.storageKey);
    if (!content) return null;
    return { artifact, content };
  }

  async publishArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
  }): Promise<Extract<PublishModelOutcome, { kind: "published" }>> {
    const outcome = await this.repository.publishArtifact(input);
    if (outcome.kind === "not_found") {
      throw new ModelPublicationDomainError(
        "dish_or_model_not_found",
        "Dish or model artifact not found for restaurant",
      );
    }
    if (outcome.kind === "not_validated") {
      this.logger.warn("model.publish_blocked_unvalidated", {
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: input.artifactId,
        actorUserId: input.actorUserId,
        errorCount: outcome.validationReport.errorCount,
      });
      throw new ModelPublicationDomainError(
        "model_not_validated",
        "Only validated GLB models can be published",
      );
    }
    if (outcome.kind === "cover_image_required") {
      this.logger.warn("model.publish_blocked_missing_cover", {
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: input.artifactId,
        actorUserId: input.actorUserId,
      });
      throw new ModelPublicationDomainError(
        "cover_image_required",
        "A valid HTTPS cover image is required before publishing a 3D model",
      );
    }

    if (outcome.changed) {
      await this.menuCacheInvalidator.invalidateRestaurantMenu(input.restaurantId);
      this.logger.info(outcome.action === "rolled_back" ? "model.rolled_back" : "model.published", {
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: input.artifactId,
        publishedVersion: outcome.overview.publishedArtifactVersion,
        actorUserId: input.actorUserId,
      });
    } else {
      this.logger.info("model.publish_idempotent_noop", {
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        artifactId: input.artifactId,
        actorUserId: input.actorUserId,
      });
    }

    return outcome;
  }

  async unpublishDishModel(input: {
    restaurantId: string;
    dishId: string;
    actorUserId: string;
  }): Promise<Extract<UnpublishModelOutcome, { kind: "unpublished" }>> {
    const outcome = await this.repository.unpublishDishModel(input);
    if (outcome.kind === "not_found") {
      throw new ModelPublicationDomainError(
        "dish_or_model_not_found",
        "Dish not found for restaurant",
      );
    }

    if (outcome.changed) {
      await this.menuCacheInvalidator.invalidateRestaurantMenu(input.restaurantId);
      this.logger.info("model.unpublished", {
        restaurantId: input.restaurantId,
        dishId: input.dishId,
        previousArtifactId: outcome.previousArtifactId,
        actorUserId: input.actorUserId,
      });
    }

    return outcome;
  }

  async rejectArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
    reason: string;
    nextAction: ModelRejectionNextAction;
  }): Promise<Extract<RejectModelOutcome, { kind: "rejected" }>> {
    const outcome = await this.repository.rejectArtifact(input);
    if (outcome.kind === "not_found") {
      throw new ModelPublicationDomainError(
        "dish_or_model_not_found",
        "Dish or model artifact not found for restaurant",
      );
    }
    if (outcome.kind === "processing_in_progress") {
      throw new ModelPublicationDomainError(
        "processing_in_progress",
        "Capture processing is already queued or running",
      );
    }

    if (outcome.unpublishedPrevious) {
      await this.menuCacheInvalidator.invalidateRestaurantMenu(input.restaurantId);
    }

    if (outcome.outboxEvent && this.outboxDispatcher) {
      try {
        await this.outboxDispatcher.dispatchPendingEvent(outcome.outboxEvent);
      } catch (error) {
        this.logger.warn("model.reject_reprocess_dispatch_deferred", {
          restaurantId: input.restaurantId,
          dishId: input.dishId,
          artifactId: input.artifactId,
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }

    this.logger.info("model.rejected", {
      restaurantId: input.restaurantId,
      dishId: input.dishId,
      artifactId: input.artifactId,
      nextAction: input.nextAction,
      unpublishedPrevious: outcome.unpublishedPrevious,
      actorUserId: input.actorUserId,
    });

    return outcome;
  }
}
