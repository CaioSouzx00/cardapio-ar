import type { Pool } from "pg";
import {
  assertValidCaptureJobTransition,
  CAPTURE_OUTBOX_EVENT_TYPE,
  captureProcessingJobPayloadSchema,
  type CaptureAngleGroup,
  type CaptureProcessingStatus,
} from "@cardapio/contracts";
import type {
  CaptureJobRepository,
  CapturePhotoInput,
  CaptureProgressUpdate,
  ClaimJobResult,
  CompletedModelArtifact,
  OutboxRepository,
  PendingOutboxEvent,
} from "../domain/capture-job.js";

type OutboxRow = {
  id: string;
  restaurant_id: string;
  aggregate_id: string;
  event_type: typeof CAPTURE_OUTBOX_EVENT_TYPE;
  payload: unknown;
  attempts: number;
  max_attempts: number;
};

type JobRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  capture_id: string;
  status: CaptureProcessingStatus;
  attempt_count: number;
  max_attempts: number;
  worker_id: string | null;
  started_at: Date | null;
  last_heartbeat_at: Date | null;
};

type PhotoRow = {
  id: string;
  slot_key: string;
  angle_group: CaptureAngleGroup;
  storage_key: string;
  sha256_hex: string;
  byte_size: number;
  width: number;
  height: number;
};

export class PostgresOutboxRepository implements OutboxRepository {
  constructor(private readonly pool: Pool) {}

  async claimPendingBatch(limit: number, leaseMs: number): Promise<PendingOutboxEvent[]> {
    const probe = await this.pool.query({
      name: "worker_outbox_has_pending",
      text: "SELECT 1 FROM capture_outbox_events WHERE status = 'pending' AND next_attempt_at <= now() LIMIT 1",
    });
    if (probe.rowCount === 0) return [];

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<OutboxRow>(
        `WITH claimed AS (
           SELECT id
           FROM capture_outbox_events
           WHERE status = 'pending' AND next_attempt_at <= now()
           ORDER BY next_attempt_at ASC, created_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE capture_outbox_events AS e
         SET next_attempt_at = now() + ($2 * interval '1 millisecond'),
             updated_at = now()
         FROM claimed
         WHERE e.id = claimed.id
         RETURNING e.id, e.restaurant_id, e.aggregate_id, e.event_type, e.payload, e.attempts, e.max_attempts`,
        [limit, leaseMs],
      );
      await client.query("COMMIT");

      return result.rows.map((row) => ({
        id: row.id,
        restaurantId: row.restaurant_id,
        aggregateId: row.aggregate_id,
        eventType: row.event_type,
        payload: captureProcessingJobPayloadSchema.parse(row.payload),
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
      }));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async markPublished(eventId: string): Promise<void> {
    await this.pool.query({
      name: "worker_outbox_mark_published",
      text: `UPDATE capture_outbox_events
             SET status = 'published', published_at = now(), last_error = NULL, updated_at = now()
             WHERE id = $1 AND status = 'pending'`,
      values: [eventId],
    });
  }

  async recordRetry(
    eventId: string,
    attempts: number,
    nextAttemptAt: Date,
    lastError: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE capture_outbox_events
       SET attempts = $2, next_attempt_at = $3, last_error = $4, updated_at = now()
       WHERE id = $1 AND status = 'pending'`,
      [eventId, attempts, nextAttemptAt, lastError.slice(0, 500)],
    );
  }

  async markDeadLetter(
    eventId: string,
    jobId: string,
    attempts: number,
    lastError: string,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE capture_outbox_events
         SET status = 'dead_letter', attempts = $2, last_error = $3, updated_at = now()
         WHERE id = $1`,
        [eventId, attempts, lastError.slice(0, 500)],
      );
      await client.query(
        `UPDATE capture_processing_jobs
         SET status = 'failed',
             finished_at = now(),
             duration_ms = COALESCE(duration_ms, 0),
             failure_code = 'queue_publish_exhausted',
             failure_reason = $2,
             updated_at = now()
         WHERE id = $1 AND status = 'queued'`,
        [jobId, lastError.slice(0, 500)],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

export class PostgresCaptureJobRepository implements CaptureJobRepository {
  constructor(private readonly pool: Pool) {}

  async claimForExecution(input: {
    jobId: string;
    restaurantId: string;
    captureId: string;
    workerId: string;
    staleAfterMs: number;
  }): Promise<ClaimJobResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const jobResult = await client.query<JobRow>(
        `SELECT id, restaurant_id, dish_id, capture_id, status, attempt_count, max_attempts,
                worker_id, started_at, last_heartbeat_at
         FROM capture_processing_jobs
         WHERE id = $1 AND restaurant_id = $2 AND capture_id = $3
         FOR UPDATE`,
        [input.jobId, input.restaurantId, input.captureId],
      );

      const existing = jobResult.rows[0];
      if (!existing) {
        await client.query("ROLLBACK");
        return { kind: "not_found" };
      }

      if (existing.status === "succeeded" || existing.status === "failed") {
        await client.query("ROLLBACK");
        return { kind: "already_finished", status: existing.status };
      }

      if (
        existing.status === "processing" &&
        existing.worker_id !== null &&
        existing.worker_id !== input.workerId &&
        existing.last_heartbeat_at !== null &&
        Date.now() - existing.last_heartbeat_at.getTime() < input.staleAfterMs
      ) {
        await client.query("ROLLBACK");
        return { kind: "active_elsewhere" };
      }

      const allowStaleReclaim = existing.status === "processing";
      assertValidCaptureJobTransition(existing.status, "processing", { allowStaleReclaim });

      const claimedResult = await client.query<JobRow>(
        `UPDATE capture_processing_jobs
         SET status = 'processing',
             worker_id = $2,
             attempt_count = attempt_count + 1,
             started_at = COALESCE(started_at, now()),
             last_heartbeat_at = now(),
             current_stage = NULL,
             progress_percent = NULL,
             progress_updated_at = NULL,
             updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, dish_id, capture_id, status, attempt_count, max_attempts,
                   worker_id, started_at, last_heartbeat_at`,
        [existing.id, input.workerId],
      );
      const claimed = claimedResult.rows[0]!;

      const photosResult = await client.query<PhotoRow>(
        `SELECT id, slot_key, angle_group, storage_key, sha256_hex, byte_size, width, height
         FROM dish_capture_photos
         WHERE restaurant_id = $1 AND capture_id = $2
         ORDER BY angle_group, slot_index, created_at`,
        [claimed.restaurant_id, claimed.capture_id],
      );
      const versionResult = await client.query<{ next_version: number }>(
        `SELECT COALESCE(MAX(artifact_version), 0) + 1 AS next_version
         FROM capture_model_artifacts
         WHERE restaurant_id = $1 AND dish_id = $2`,
        [claimed.restaurant_id, claimed.dish_id],
      );
      await client.query("COMMIT");

      const photos: CapturePhotoInput[] = photosResult.rows.map((row) => ({
        id: row.id,
        slotKey: row.slot_key,
        angleGroup: row.angle_group,
        storageKey: row.storage_key,
        sha256Hex: row.sha256_hex,
        byteSize: row.byte_size,
        width: row.width,
        height: row.height,
      }));

      return {
        kind: "claimed",
        job: {
          id: claimed.id,
          restaurantId: claimed.restaurant_id,
          dishId: claimed.dish_id,
          captureId: claimed.capture_id,
          status: claimed.status,
          previousStatus: existing.status,
          attemptCount: claimed.attempt_count,
          maxAttempts: claimed.max_attempts,
          workerId: input.workerId,
          startedAt: claimed.started_at!,
          nextArtifactVersion: Number(versionResult.rows[0]?.next_version ?? 1),
        },
        photos,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async heartbeat(jobId: string, workerId: string): Promise<boolean> {
    const result = await this.pool.query({
      name: "worker_job_heartbeat",
      text: `UPDATE capture_processing_jobs
             SET last_heartbeat_at = now(), updated_at = now()
             WHERE id = $1 AND status = 'processing' AND worker_id = $2`,
      values: [jobId, workerId],
    });
    return result.rowCount === 1;
  }

  async updateProgress(
    jobId: string,
    workerId: string,
    update: CaptureProgressUpdate,
  ): Promise<boolean> {
    const result = await this.pool.query({
      name: "worker_job_update_progress",
      text: `UPDATE capture_processing_jobs
             SET current_stage = $3,
                 progress_percent = $4,
                 progress_updated_at = now(),
                 last_heartbeat_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status = 'processing' AND worker_id = $2`,
      values: [jobId, workerId, update.stage, update.progressPercent],
    });
    return result.rowCount === 1;
  }

  async markSucceeded(
    jobId: string,
    workerId: string,
    durationMs: number,
    artifact?: CompletedModelArtifact,
  ): Promise<boolean> {
    if (!artifact) {
      const result = await this.pool.query({
        name: "worker_job_mark_succeeded",
        text: `UPDATE capture_processing_jobs
               SET status = 'succeeded',
                   finished_at = now(),
                   duration_ms = $3,
                   last_heartbeat_at = now(),
                   current_stage = NULL,
                   progress_percent = NULL,
                   progress_updated_at = NULL,
                   failure_code = NULL,
                   failure_reason = NULL,
                   updated_at = now()
               WHERE id = $1 AND status = 'processing' AND worker_id = $2`,
        values: [jobId, workerId, durationMs],
      });
      return result.rowCount === 1;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const jobUpdate = await client.query<{
        restaurant_id: string;
        dish_id: string;
        capture_id: string;
      }>(
        `UPDATE capture_processing_jobs
         SET status = 'succeeded',
             finished_at = now(),
             duration_ms = $3,
             last_heartbeat_at = now(),
             current_stage = NULL,
             progress_percent = NULL,
             progress_updated_at = NULL,
             failure_code = NULL,
             failure_reason = NULL,
             updated_at = now()
         WHERE id = $1 AND status = 'processing' AND worker_id = $2
         RETURNING restaurant_id, dish_id, capture_id`,
        [jobId, workerId, durationMs],
      );
      if (jobUpdate.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }

      const row = jobUpdate.rows[0]!;
      await client.query(
        `INSERT INTO capture_model_artifacts (
           restaurant_id, dish_id, capture_id, job_id, artifact_version, format,
           storage_key, sha256_hex, byte_size, triangle_count, vertex_count, texture_count,
           pipeline_version, engine, engine_version, tool_versions, pipeline_config,
           dimensions, compression, quality_metrics, validation_status, validation_report,
           eligible_for_publish
         ) VALUES (
           $1, $2, $3, $4, $5, 'glb',
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15::jsonb, $16::jsonb,
           $17::jsonb, $18::jsonb, $19::jsonb, $20, $21::jsonb,
           $22
         )`,
        [
          row.restaurant_id,
          row.dish_id,
          row.capture_id,
          jobId,
          artifact.artifactVersion,
          artifact.storageKey,
          artifact.sha256Hex,
          artifact.byteSize,
          artifact.triangleCount,
          artifact.vertexCount,
          artifact.textureCount,
          artifact.pipelineVersion,
          artifact.engine,
          artifact.engineVersion,
          JSON.stringify(artifact.toolVersions),
          JSON.stringify(artifact.pipelineConfig),
          JSON.stringify(artifact.dimensions),
          JSON.stringify(artifact.compression),
          JSON.stringify(artifact.qualityMetrics),
          artifact.validationReport.valid ? "passed" : "failed",
          JSON.stringify(artifact.validationReport),
          artifact.eligibleForPublish && artifact.validationReport.valid,
        ],
      );

      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async markRetryPending(
    jobId: string,
    workerId: string,
    failureCode: string,
    failureReason: string,
  ): Promise<void> {
    await this.pool.query({
      name: "worker_job_mark_retry",
      text: `UPDATE capture_processing_jobs
             SET status = 'queued',
                 worker_id = NULL,
                 last_heartbeat_at = now(),
                 current_stage = NULL,
                 progress_percent = NULL,
                 progress_updated_at = NULL,
                 failure_code = $3,
                 failure_reason = $4,
                 updated_at = now()
             WHERE id = $1 AND status = 'processing' AND worker_id = $2`,
      values: [jobId, workerId, failureCode.slice(0, 64), failureReason.slice(0, 500)],
    });
  }

  async markFailed(
    jobId: string,
    workerId: string,
    durationMs: number,
    failureCode: string,
    failureReason: string,
  ): Promise<boolean> {
    const result = await this.pool.query({
      name: "worker_job_mark_failed",
      text: `UPDATE capture_processing_jobs
             SET status = 'failed',
                 finished_at = now(),
                 duration_ms = $3,
                 last_heartbeat_at = now(),
                 current_stage = NULL,
                 progress_percent = NULL,
                 progress_updated_at = NULL,
                 failure_code = $4,
                 failure_reason = $5,
                 updated_at = now()
             WHERE id = $1 AND status = 'processing' AND worker_id = $2`,
      values: [jobId, workerId, durationMs, failureCode.slice(0, 64), failureReason.slice(0, 500)],
    });
    return result.rowCount === 1;
  }
}
