import type {
  ModelAuditAction,
  ModelRejectionNextAction,
  ModelValidationReport,
} from "@cardapio/contracts";
import { DomainError } from "../../../shared/errors/domain-error.js";
import type { CaptureModelArtifact, CaptureOutboxEvent } from "../../captures/domain/capture.js";

export type ModelAuditEntry = {
  id: string;
  restaurantId: string;
  dishId: string;
  artifactId: string;
  artifactVersion: number;
  previousArtifactId: string | null;
  previousArtifactVersion: number | null;
  action: ModelAuditAction;
  actorUserId: string;
  actorEmail: string;
  reason: string | null;
  createdAt: Date;
};

export type DishModelOverview = {
  dishId: string;
  publishedArtifactId: string | null;
  publishedArtifactVersion: number | null;
  artifacts: CaptureModelArtifact[];
  auditLogs: ModelAuditEntry[];
};

export type PublishModelOutcome =
  | {
      kind: "published";
      changed: boolean;
      action: "published" | "rolled_back" | null;
      overview: DishModelOverview;
    }
  | { kind: "not_found" }
  | { kind: "not_validated"; validationReport: ModelValidationReport };

export type UnpublishModelOutcome =
  | {
      kind: "unpublished";
      changed: boolean;
      previousArtifactId: string | null;
      overview: DishModelOverview;
    }
  | { kind: "not_found" };

export type RejectModelOutcome =
  | {
      kind: "rejected";
      unpublishedPrevious: boolean;
      overview: DishModelOverview;
      outboxEvent: CaptureOutboxEvent | null;
    }
  | { kind: "not_found" }
  | { kind: "processing_in_progress" };

export interface ModelPublicationRepository {
  getDishModelOverview(restaurantId: string, dishId: string): Promise<DishModelOverview | null>;
  findArtifactById(
    restaurantId: string,
    dishId: string,
    artifactId: string,
  ): Promise<CaptureModelArtifact | null>;
  publishArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
  }): Promise<PublishModelOutcome>;
  unpublishDishModel(input: {
    restaurantId: string;
    dishId: string;
    actorUserId: string;
  }): Promise<UnpublishModelOutcome>;
  rejectArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
    reason: string;
    nextAction: ModelRejectionNextAction;
  }): Promise<RejectModelOutcome>;
}

export interface MenuCacheInvalidator {
  invalidateRestaurantMenu(restaurantId: string): Promise<void>;
}

export type ModelPublicationDomainErrorCode =
  "dish_or_model_not_found" | "model_not_validated" | "processing_in_progress";

export class ModelPublicationDomainError extends DomainError {
  declare readonly code: ModelPublicationDomainErrorCode;

  constructor(code: ModelPublicationDomainErrorCode, message: string) {
    super(code, message);
  }
}
