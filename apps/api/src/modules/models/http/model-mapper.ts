import type { DishModelOverviewDto, ModelAuditEntryDto } from "@cardapio/contracts";
import { toCaptureModelArtifactDto } from "../../captures/index.js";
import type { DishModelOverview, ModelAuditEntry } from "../domain/model-publication.js";

export function toModelAuditEntryDto(entry: ModelAuditEntry): ModelAuditEntryDto {
  return {
    id: entry.id,
    dishId: entry.dishId,
    artifactId: entry.artifactId,
    artifactVersion: entry.artifactVersion,
    previousArtifactId: entry.previousArtifactId,
    previousArtifactVersion: entry.previousArtifactVersion,
    action: entry.action,
    actorUserId: entry.actorUserId,
    actorEmail: entry.actorEmail,
    reason: entry.reason,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toDishModelOverviewDto(overview: DishModelOverview): DishModelOverviewDto {
  return {
    dishId: overview.dishId,
    publishedArtifactId: overview.publishedArtifactId,
    publishedArtifactVersion: overview.publishedArtifactVersion,
    artifacts: overview.artifacts.map(toCaptureModelArtifactDto),
    auditLogs: overview.auditLogs.map(toModelAuditEntryDto),
  };
}
