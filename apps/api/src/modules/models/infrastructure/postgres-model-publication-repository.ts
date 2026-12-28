import type { Pool, PoolClient } from "pg";
import {
  assertValidCaptureJobTransition,
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_EVENT_TYPE,
  captureProcessingJobPayloadSchema,
  type CAPTURE_PROTOCOL_VERSION,
  type ModelAuditAction,
  type ModelRejectionNextAction,
} from "@cardapio/contracts";
import type { CaptureModelArtifact } from "../../captures/domain/capture.js";
import type {
  DishModelOverview,
  ModelAuditEntry,
  ModelPublicationRepository,
  PublishModelOutcome,
  RejectModelOutcome,
  UnpublishModelOutcome,
} from "../domain/model-publication.js";
import {
  MODEL_ARTIFACT_ENRICHED_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_JOIN,
  OUTBOX_COLUMNS,
  mapModelArtifactRow,
  mapOutboxRow,
  type JobRow,
  type ModelArtifactRow,
  type OutboxRow,
  JOB_COLUMNS,
} from "../../captures/infrastructure/capture-row-mapper.js";

type DishLockRow = {
  id: string;
  published_model_artifact_id: string | null;
};

type AuditLogRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  artifact_id: string;
  artifact_version: number;
  previous_artifact_id: string | null;
  previous_artifact_version: number | null;
  action: ModelAuditAction;
  actor_user_id: string;
  actor_email: string;
  reason: string | null;
  created_at: Date;
};

function mapAuditRow(row: AuditLogRow): ModelAuditEntry {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    artifactId: row.artifact_id,
    artifactVersion: row.artifact_version,
    previousArtifactId: row.previous_artifact_id,
    previousArtifactVersion: row.previous_artifact_version,
    action: row.action,
    actorUserId: row.actor_user_id,
    actorEmail: row.actor_email,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

export class PostgresModelPublicationRepository implements ModelPublicationRepository {
  constructor(private readonly pool: Pool) {}

  private async withTransaction<T>(
    fn: (client: PoolClient) => Promise<{ commit: boolean; value: T }>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const outcome = await fn(client);
      await client.query(outcome.commit ? "COMMIT" : "ROLLBACK");
      return outcome.value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async lockDishForUpdate(
    client: PoolClient,
    restaurantId: string,
    dishId: string,
  ): Promise<DishLockRow | null> {
    const result = await client.query<DishLockRow>(
      `SELECT id, published_model_artifact_id
       FROM dishes
       WHERE restaurant_id = $1 AND id = $2
       FOR UPDATE`,
      [restaurantId, dishId],
    );
    return result.rows[0] ?? null;
  }

  private async loadOverview(
    client: Pool | PoolClient,
    restaurantId: string,
    dishId: string,
  ): Promise<DishModelOverview | null> {
    const dishResult = await client.query<{
      id: string;
      published_model_artifact_id: string | null;
      published_model_version: number | null;
    }>(
      `SELECT d.id, d.published_model_artifact_id, pma.artifact_version AS published_model_version
       FROM dishes d
       LEFT JOIN capture_model_artifacts pma
         ON pma.id = d.published_model_artifact_id
        AND pma.restaurant_id = d.restaurant_id
        AND pma.dish_id = d.id
       WHERE d.restaurant_id = $1 AND d.id = $2`,
      [restaurantId, dishId],
    );
    const dishRow = dishResult.rows[0];
    if (!dishRow) return null;

    const [artifactsResult, auditResult] = await Promise.all([
      client.query<ModelArtifactRow>(
        `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
         ${MODEL_ARTIFACT_ENRICHED_JOIN}
         WHERE a.restaurant_id = $1 AND a.dish_id = $2
         ORDER BY a.artifact_version DESC`,
        [restaurantId, dishId],
      ),
      client.query<AuditLogRow>(
        `SELECT l.id, l.restaurant_id, l.dish_id, l.artifact_id,
                a.artifact_version,
                l.previous_artifact_id,
                pa.artifact_version AS previous_artifact_version,
                l.action, l.actor_user_id, u.email AS actor_email, l.reason, l.created_at
         FROM model_publication_audit_logs l
         JOIN capture_model_artifacts a
           ON a.id = l.artifact_id AND a.restaurant_id = l.restaurant_id AND a.dish_id = l.dish_id
         LEFT JOIN capture_model_artifacts pa
           ON pa.id = l.previous_artifact_id AND pa.restaurant_id = l.restaurant_id AND pa.dish_id = l.dish_id
         JOIN admin_users u
           ON u.id = l.actor_user_id
         WHERE l.restaurant_id = $1 AND l.dish_id = $2
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 50`,
        [restaurantId, dishId],
      ),
    ]);

    return {
      dishId,
      publishedArtifactId: dishRow.published_model_artifact_id,
      publishedArtifactVersion: dishRow.published_model_version,
      artifacts: artifactsResult.rows.map(mapModelArtifactRow),
      auditLogs: auditResult.rows.map(mapAuditRow),
    };
  }

  async getDishModelOverview(
    restaurantId: string,
    dishId: string,
  ): Promise<DishModelOverview | null> {
    return this.loadOverview(this.pool, restaurantId, dishId);
  }

  async findArtifactById(
    restaurantId: string,
    dishId: string,
    artifactId: string,
  ): Promise<CaptureModelArtifact | null> {
    const result = await this.pool.query<ModelArtifactRow>(
      `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
       ${MODEL_ARTIFACT_ENRICHED_JOIN}
       WHERE a.restaurant_id = $1 AND a.dish_id = $2 AND a.id = $3
       LIMIT 1`,
      [restaurantId, dishId, artifactId],
    );
    return result.rows[0] ? mapModelArtifactRow(result.rows[0]) : null;
  }

  async publishArtifact(input: {
    restaurantId: string;
    dishId: string;
    artifactId: string;
    actorUserId: string;
  }): Promise<PublishModelOutcome> {
    return this.withTransaction<PublishModelOutcome>(async (client) => {
      const dish = await this.lockDishForUpdate(client, input.restaurantId, input.dishId);
      if (!dish) return { commit: false, value: { kind: "not_found" } };

      const targetResult = await client.query<ModelArtifactRow>(
        `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
         ${MODEL_ARTIFACT_ENRICHED_JOIN}
         WHERE a.restaurant_id = $1 AND a.dish_id = $2 AND a.id = $3
         FOR UPDATE OF a`,
        [input.restaurantId, input.dishId, input.artifactId],
      );
      const targetRow = targetResult.rows[0];
      if (!targetRow) return { commit: false, value: { kind: "not_found" } };

      const target = mapModelArtifactRow(targetRow);
      if (!target.eligibleForPublish || target.validationStatus !== "passed") {
        return {
          commit: false,
          value: { kind: "not_validated", validationReport: target.validationReport },
        };
      }

      if (dish.published_model_artifact_id === target.id) {
        const overview = (await this.loadOverview(client, input.restaurantId, input.dishId))!;
        return {
          commit: true,
          value: { kind: "published", changed: false, action: null, overview },
        };
      }

      let action: "published" | "rolled_back" = "published";
      if (dish.published_model_artifact_id !== null) {
        const previousVersionResult = await client.query<{ artifact_version: number }>(
          `SELECT artifact_version
           FROM capture_model_artifacts
           WHERE restaurant_id = $1 AND dish_id = $2 AND id = $3`,
          [input.restaurantId, input.dishId, dish.published_model_artifact_id],
        );
        const previousVersion = previousVersionResult.rows[0]?.artifact_version;
        if (previousVersion !== undefined && target.artifactVersion < previousVersion) {
          action = "rolled_back";
        }
      }

      if (target.publishedAt === null) {
        await client.query(
          `UPDATE capture_model_artifacts
              SET published_at = now()
            WHERE restaurant_id = $1 AND dish_id = $2 AND id = $3 AND published_at IS NULL`,
          [input.restaurantId, input.dishId, target.id],
        );
      }

      await client.query(
        `INSERT INTO capture_model_reviews (
           artifact_id, restaurant_id, dish_id, review_status, reviewed_by_user_id, reviewed_at,
           rejection_reason, requested_next_action, updated_at
         ) VALUES ($1, $2, $3, 'approved', $4, now(), NULL, NULL, now())
         ON CONFLICT (artifact_id) DO UPDATE SET
           review_status = 'approved',
           reviewed_by_user_id = EXCLUDED.reviewed_by_user_id,
           reviewed_at = now(),
           rejection_reason = NULL,
           requested_next_action = NULL,
           updated_at = now()`,
        [target.id, input.restaurantId, input.dishId, input.actorUserId],
      );

      await client.query(
        `UPDATE dishes
            SET published_model_artifact_id = $3, updated_at = now()
          WHERE restaurant_id = $1 AND id = $2`,
        [input.restaurantId, input.dishId, target.id],
      );

      await client.query(
        `UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1`,
        [input.restaurantId],
      );

      await client.query(
        `INSERT INTO model_publication_audit_logs (
           restaurant_id, dish_id, artifact_id, previous_artifact_id, action, actor_user_id, reason
         ) VALUES ($1, $2, $3, $4, $5, $6, NULL)`,
        [
          input.restaurantId,
          input.dishId,
          target.id,
          dish.published_model_artifact_id,
          action,
          input.actorUserId,
        ],
      );

      const overview = (await this.loadOverview(client, input.restaurantId, input.dishId))!;
      return {
        commit: true,
        value: { kind: "published", changed: true, action, overview },
      };
    });
  }

  async unpublishDishModel(input: {
    restaurantId: string;
    dishId: string;
    actorUserId: string;
  }): Promise<UnpublishModelOutcome> {
    return this.withTransaction<UnpublishModelOutcome>(async (client) => {
      const dish = await this.lockDishForUpdate(client, input.restaurantId, input.dishId);
      if (!dish) return { commit: false, value: { kind: "not_found" } };

      if (dish.published_model_artifact_id === null) {
        const overview = (await this.loadOverview(client, input.restaurantId, input.dishId))!;
        return {
          commit: true,
          value: { kind: "unpublished", changed: false, previousArtifactId: null, overview },
        };
      }

      const previousArtifactId = dish.published_model_artifact_id;
      await client.query(
        `UPDATE dishes
            SET published_model_artifact_id = NULL, updated_at = now()
          WHERE restaurant_id = $1 AND id = $2`,
        [input.restaurantId, input.dishId],
      );

      await client.query(
        `UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1`,
        [input.restaurantId],
      );

      await client.query(
        `INSERT INTO model_publication_audit_logs (
           restaurant_id, dish_id, artifact_id, previous_artifact_id, action, actor_user_id, reason
         ) VALUES ($1, $2, $3, $3, 'unpublished', $4, NULL)`,
        [input.restaurantId, input.dishId, previousArtifactId, input.actorUserId],
      );

      const overview = (await this.loadOverview(client, input.restaurantId, input.dishId))!;
      return {
        commit: true,
        value: { kind: "unpublished", changed: true, previousArtifactId, overview },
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
    return this.withTransaction<RejectModelOutcome>(async (client) => {
      const dish = await this.lockDishForUpdate(client, input.restaurantId, input.dishId);
      if (!dish) return { commit: false, value: { kind: "not_found" } };

      const targetResult = await client.query<{
        id: string;
        capture_id: string;
        protocol_version: typeof CAPTURE_PROTOCOL_VERSION;
      }>(
        `SELECT a.id, a.capture_id, c.protocol_version
         FROM capture_model_artifacts a
         JOIN dish_captures c
           ON c.restaurant_id = a.restaurant_id AND c.id = a.capture_id
         WHERE a.restaurant_id = $1 AND a.dish_id = $2 AND a.id = $3
         FOR UPDATE OF a`,
        [input.restaurantId, input.dishId, input.artifactId],
      );
      const target = targetResult.rows[0];
      if (!target) return { commit: false, value: { kind: "not_found" } };

      let outboxEvent: ReturnType<typeof mapOutboxRow> | null = null;
      if (input.nextAction === "reprocess") {
        const jobResult = await client.query<JobRow>(
          `SELECT ${JOB_COLUMNS}
           FROM capture_processing_jobs
           WHERE restaurant_id = $1 AND capture_id = $2
           FOR UPDATE`,
          [input.restaurantId, target.capture_id],
        );
        const existingJob = jobResult.rows[0];
        if (
          existingJob &&
          (existingJob.status === "queued" || existingJob.status === "processing")
        ) {
          return { commit: false, value: { kind: "processing_in_progress" } };
        }

        let jobRow: JobRow;
        if (existingJob) {
          assertValidCaptureJobTransition(existingJob.status, "queued");
          const updatedJob = await client.query<JobRow>(
            `UPDATE capture_processing_jobs
             SET status = 'queued',
                 current_stage = NULL,
                 progress_percent = NULL,
                 progress_updated_at = NULL,
                 attempt_count = 0,
                 worker_id = NULL,
                 queued_at = now(),
                 started_at = NULL,
                 last_heartbeat_at = NULL,
                 finished_at = NULL,
                 duration_ms = NULL,
                 failure_code = NULL,
                 failure_reason = NULL,
                 updated_at = now()
             WHERE id = $1 AND status IN ('succeeded', 'failed')
             RETURNING ${JOB_COLUMNS}`,
            [existingJob.id],
          );
          if (updatedJob.rowCount !== 1) {
            return { commit: false, value: { kind: "processing_in_progress" } };
          }
          jobRow = updatedJob.rows[0]!;
        } else {
          const insertedJob = await client.query<JobRow>(
            `INSERT INTO capture_processing_jobs (
               restaurant_id, dish_id, capture_id, status, attempt_count, max_attempts
             ) VALUES ($1, $2, $3, 'queued', 0, $4)
             RETURNING ${JOB_COLUMNS}`,
            [input.restaurantId, input.dishId, target.capture_id, CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS],
          );
          jobRow = insertedJob.rows[0]!;
        }

        const payload = captureProcessingJobPayloadSchema.parse({
          jobId: jobRow.id,
          captureId: target.capture_id,
          dishId: input.dishId,
          restaurantId: input.restaurantId,
          protocolVersion: target.protocol_version,
        });

        const outboxResult = await client.query<OutboxRow>(
          `INSERT INTO capture_outbox_events (
             restaurant_id, aggregate_type, aggregate_id, event_type, payload, status, max_attempts
           ) VALUES ($1, 'capture_processing_job', $2, $3, $4::jsonb, 'pending', $5)
           ON CONFLICT (aggregate_id, event_type) DO UPDATE SET
             payload = EXCLUDED.payload,
             status = 'pending',
             attempts = 0,
             next_attempt_at = now(),
             published_at = NULL,
             last_error = NULL,
             updated_at = now()
           RETURNING ${OUTBOX_COLUMNS}`,
          [
            input.restaurantId,
            jobRow.id,
            CAPTURE_OUTBOX_EVENT_TYPE,
            JSON.stringify(payload),
            CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
          ],
        );
        outboxEvent = mapOutboxRow(outboxResult.rows[0]!);
      }

      await client.query(
        `INSERT INTO capture_model_reviews (
           artifact_id, restaurant_id, dish_id, review_status, reviewed_by_user_id, reviewed_at,
           rejection_reason, requested_next_action, updated_at
         ) VALUES ($1, $2, $3, 'rejected', $4, now(), $5, $6, now())
         ON CONFLICT (artifact_id) DO UPDATE SET
           review_status = 'rejected',
           reviewed_by_user_id = EXCLUDED.reviewed_by_user_id,
           reviewed_at = now(),
           rejection_reason = EXCLUDED.rejection_reason,
           requested_next_action = EXCLUDED.requested_next_action,
           updated_at = now()`,
        [
          target.id,
          input.restaurantId,
          input.dishId,
          input.actorUserId,
          input.reason,
          input.nextAction,
        ],
      );

      let unpublishedPrevious = false;
      if (dish.published_model_artifact_id === target.id) {
        unpublishedPrevious = true;
        await client.query(
          `UPDATE dishes
              SET published_model_artifact_id = NULL, updated_at = now()
            WHERE restaurant_id = $1 AND id = $2`,
          [input.restaurantId, input.dishId],
        );
        await client.query(
          `UPDATE restaurants
              SET menu_cache_version = menu_cache_version + 1
            WHERE id = $1`,
          [input.restaurantId],
        );
        await client.query(
          `INSERT INTO model_publication_audit_logs (
             restaurant_id, dish_id, artifact_id, previous_artifact_id, action, actor_user_id, reason
           ) VALUES ($1, $2, $3, $3, 'unpublished', $4, $5)`,
          [input.restaurantId, input.dishId, target.id, input.actorUserId, input.reason],
        );
      }

      await client.query(
        `INSERT INTO model_publication_audit_logs (
           restaurant_id, dish_id, artifact_id, previous_artifact_id, action, actor_user_id, reason
         ) VALUES ($1, $2, $3, $4, 'rejected', $5, $6)`,
        [
          input.restaurantId,
          input.dishId,
          target.id,
          dish.published_model_artifact_id,
          input.actorUserId,
          input.reason,
        ],
      );

      const overview = (await this.loadOverview(client, input.restaurantId, input.dishId))!;
      return {
        commit: true,
        value: {
          kind: "rejected",
          unpublishedPrevious,
          overview,
          outboxEvent,
        },
      };
    });
  }
}
