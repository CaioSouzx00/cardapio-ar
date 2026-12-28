import type { Pool, PoolClient } from "pg";
import { context, propagation, trace } from "@opentelemetry/api";
import {
  assertValidCaptureJobTransition,
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_PROTOCOL_RULES,
  captureProcessingJobPayloadSchema,
  evaluateCaptureProtocol,
} from "@cardapio/contracts";
import type {
  CaptureProcessingJob,
  CaptureWriteRepository,
  DeletePhotoResult,
  DishCapture,
  ReprocessCaptureResult,
  SubmitCaptureResult,
  UpsertCapturePhotoRecord,
  UpsertPhotoResult,
} from "../domain/capture.js";
import {
  JOB_COLUMNS,
  OUTBOX_COLUMNS,
  mapOutboxRow,
  type JobRow,
  type OutboxRow,
} from "../../../shared/db/capture-artifact-mapper.js";
import { withTransaction } from "../../../shared/db/transaction.js";
import {
  CAPTURE_COLUMNS,
  loadCapturePhotos,
  loadLatestModelArtifact,
  mapCaptureRow,
  mapJobRow,
  type CaptureRow,
} from "./capture-row-mapper.js";

export class PostgresCaptureWriteRepository implements CaptureWriteRepository {
  constructor(private readonly pool: Pool) {}

  private currentTraceparent(): string | null {
    if (!trace.getSpan(context.active())) return null;
    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    return carrier.traceparent ?? null;
  }

  private async lockCaptureForUpdate(
    client: PoolClient,
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureRow | null> {
    const result = await client.query<CaptureRow>(
      `SELECT ${CAPTURE_COLUMNS} FROM dish_captures WHERE restaurant_id = $1 AND dish_id = $2 AND id = $3 FOR UPDATE`,
      [restaurantId, dishId, captureId],
    );
    return result.rows[0] ?? null;
  }

  private async ensureJobAndOutboxInTransaction(
    client: PoolClient,
    captureRow: CaptureRow,
  ): Promise<{
    job: CaptureProcessingJob;
    outboxEvent: ReturnType<typeof mapOutboxRow> | null;
  }> {
    await client.query(
      `INSERT INTO capture_processing_jobs (
         restaurant_id, dish_id, capture_id, status, attempt_count, max_attempts
       ) VALUES ($1, $2, $3, 'queued', 0, $4)
       ON CONFLICT (capture_id) DO NOTHING`,
      [
        captureRow.restaurant_id,
        captureRow.dish_id,
        captureRow.id,
        CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
      ],
    );

    const [jobResult, artifact] = await Promise.all([
      client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND capture_id = $2`,
        [captureRow.restaurant_id, captureRow.id],
      ),
      loadLatestModelArtifact(client, captureRow.restaurant_id, captureRow.id),
    ]);
    const job = mapJobRow(jobResult.rows[0]!, artifact);

    const payload = captureProcessingJobPayloadSchema.parse({
      jobId: job.id,
      captureId: captureRow.id,
      dishId: captureRow.dish_id,
      restaurantId: captureRow.restaurant_id,
      protocolVersion: captureRow.protocol_version,
    });

    await client.query(
      `INSERT INTO capture_outbox_events (
         restaurant_id, aggregate_type, aggregate_id, event_type, payload, status, max_attempts, traceparent
       ) VALUES ($1, 'capture_processing_job', $2, $3, $4::jsonb, 'pending', $5, $6)
       ON CONFLICT (aggregate_id, event_type) DO NOTHING`,
      [
        captureRow.restaurant_id,
        job.id,
        CAPTURE_OUTBOX_EVENT_TYPE,
        JSON.stringify(payload),
        CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
        this.currentTraceparent(),
      ],
    );

    const outboxResult = await client.query<OutboxRow>(
      `SELECT ${OUTBOX_COLUMNS} FROM capture_outbox_events WHERE aggregate_id = $1 AND event_type = $2 AND status = 'pending'`,
      [job.id, CAPTURE_OUTBOX_EVENT_TYPE],
    );

    return {
      job,
      outboxEvent: outboxResult.rows[0] ? mapOutboxRow(outboxResult.rows[0]) : null,
    };
  }

  async createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture | null> {
    return withTransaction<DishCapture | null>(this.pool, async (client) => {
      const dish = await client.query(
        "SELECT id FROM dishes WHERE restaurant_id = $1 AND id = $2",
        [restaurantId, dishId],
      );
      if (dish.rowCount !== 1) return { commit: false, value: null };

      await client.query(
        `INSERT INTO dish_captures (restaurant_id, dish_id, created_by_user_id, status, protocol_version)
         VALUES ($1, $2, $3, 'draft', 'v1')
         ON CONFLICT (restaurant_id, dish_id) WHERE status = 'draft' DO NOTHING`,
        [restaurantId, dishId, userId],
      );
      const draftResult = await client.query<CaptureRow>(
        `SELECT ${CAPTURE_COLUMNS} FROM dish_captures WHERE restaurant_id = $1 AND dish_id = $2 AND status = 'draft'`,
        [restaurantId, dishId],
      );
      const draftRow = draftResult.rows[0]!;
      return {
        commit: true,
        value: mapCaptureRow(draftRow, await loadCapturePhotos(client, restaurantId, draftRow.id)),
      };
    });
  }

  async upsertDraftPhoto(input: UpsertCapturePhotoRecord): Promise<UpsertPhotoResult> {
    return withTransaction<UpsertPhotoResult>(this.pool, async (client) => {
      const captureRow = await this.lockCaptureForUpdate(
        client,
        input.restaurantId,
        input.dishId,
        input.captureId,
      );
      if (!captureRow) return { commit: false, value: { kind: "not_found" } };
      if (captureRow.status !== "draft") return { commit: false, value: { kind: "locked" } };

      const existingRows = await client.query<{ slot_key: string; storage_key: string }>(
        "SELECT slot_key, storage_key FROM dish_capture_photos WHERE restaurant_id = $1 AND capture_id = $2",
        [input.restaurantId, input.captureId],
      );
      const existingSlot = existingRows.rows.find((row) => row.slot_key === input.slotKey);
      if (!existingSlot && existingRows.rows.length >= CAPTURE_PROTOCOL_RULES.maxTotalPhotos) {
        return { commit: false, value: { kind: "limit_exceeded" } };
      }

      await client.query(
        `INSERT INTO dish_capture_photos (
           capture_id, restaurant_id, dish_id, slot_key, angle_group, slot_index, target_angle_deg,
           storage_key, sha256_hex, mime_type, byte_size, width, height, orientation,
           capture_source, location_metadata_stripped, captured_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (capture_id, slot_key) DO UPDATE SET
           angle_group = EXCLUDED.angle_group, slot_index = EXCLUDED.slot_index,
           target_angle_deg = EXCLUDED.target_angle_deg, storage_key = EXCLUDED.storage_key,
           sha256_hex = EXCLUDED.sha256_hex, mime_type = EXCLUDED.mime_type, byte_size = EXCLUDED.byte_size,
           width = EXCLUDED.width, height = EXCLUDED.height, orientation = EXCLUDED.orientation,
           capture_source = EXCLUDED.capture_source, location_metadata_stripped = EXCLUDED.location_metadata_stripped,
           captured_at = EXCLUDED.captured_at, updated_at = now()`,
        [
          input.captureId,
          input.restaurantId,
          input.dishId,
          input.slotKey,
          input.angleGroup,
          input.slotIndex,
          input.targetAngleDeg,
          input.storageKey,
          input.sha256Hex,
          input.mimeType,
          input.byteSize,
          input.width,
          input.height,
          input.orientation,
          input.captureSource,
          input.locationMetadataStripped,
          input.capturedAt,
        ],
      );

      const updated = await client.query<CaptureRow>(
        `UPDATE dish_captures SET updated_at = now() WHERE restaurant_id = $1 AND id = $2 RETURNING ${CAPTURE_COLUMNS}`,
        [input.restaurantId, input.captureId],
      );
      return {
        commit: true,
        value: {
          kind: "saved",
          capture: mapCaptureRow(
            updated.rows[0]!,
            await loadCapturePhotos(client, input.restaurantId, input.captureId),
          ),
          replacedStorageKey: existingSlot ? existingSlot.storage_key : null,
        },
      };
    });
  }

  async deleteDraftPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    slotKey: string,
  ): Promise<DeletePhotoResult> {
    return withTransaction<DeletePhotoResult>(this.pool, async (client) => {
      const captureRow = await this.lockCaptureForUpdate(client, restaurantId, dishId, captureId);
      if (!captureRow) return { commit: false, value: { kind: "not_found" } };
      if (captureRow.status !== "draft") return { commit: false, value: { kind: "locked" } };

      const deleted = await client.query<{ storage_key: string }>(
        "DELETE FROM dish_capture_photos WHERE restaurant_id = $1 AND dish_id = $2 AND capture_id = $3 AND slot_key = $4 RETURNING storage_key",
        [restaurantId, dishId, captureId, slotKey],
      );
      if (deleted.rowCount !== 1) return { commit: false, value: { kind: "not_found" } };

      const updated = await client.query<CaptureRow>(
        `UPDATE dish_captures SET updated_at = now() WHERE restaurant_id = $1 AND id = $2 RETURNING ${CAPTURE_COLUMNS}`,
        [restaurantId, captureId],
      );
      return {
        commit: true,
        value: {
          kind: "deleted",
          capture: mapCaptureRow(
            updated.rows[0]!,
            await loadCapturePhotos(client, restaurantId, captureId),
          ),
          deletedStorageKey: deleted.rows[0]!.storage_key,
        },
      };
    });
  }

  async submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<SubmitCaptureResult> {
    return withTransaction<SubmitCaptureResult>(this.pool, async (client) => {
      const captureRow = await this.lockCaptureForUpdate(client, restaurantId, dishId, captureId);
      if (!captureRow) return { commit: false, value: { kind: "not_found" } };
      if (captureRow.status === "archived") return { commit: false, value: { kind: "locked" } };

      const photos = await loadCapturePhotos(client, restaurantId, captureId);

      if (captureRow.status === "submitted") {
        const { job, outboxEvent } = await this.ensureJobAndOutboxInTransaction(client, captureRow);
        return {
          commit: true,
          value: {
            kind: "submitted",
            capture: mapCaptureRow(captureRow, photos, job),
            outboxEvent,
            created: false,
          },
        };
      }

      const validation = evaluateCaptureProtocol(
        photos.map((p) => ({
          slotKey: p.slotKey,
          angleGroup: p.angleGroup,
          width: p.width,
          height: p.height,
        })),
      );
      if (!validation.complete) return { commit: false, value: { kind: "incomplete", validation } };

      const submittedResult = await client.query<CaptureRow>(
        `UPDATE dish_captures SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE restaurant_id = $1 AND id = $2 RETURNING ${CAPTURE_COLUMNS}`,
        [restaurantId, captureId],
      );
      const submittedRow = submittedResult.rows[0]!;
      const { job, outboxEvent } = await this.ensureJobAndOutboxInTransaction(client, submittedRow);
      return {
        commit: true,
        value: {
          kind: "submitted",
          capture: mapCaptureRow(submittedRow, photos, job),
          outboxEvent,
          created: true,
        },
      };
    });
  }

  async reprocessCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<ReprocessCaptureResult> {
    return withTransaction<ReprocessCaptureResult>(this.pool, async (client) => {
      const captureRow = await this.lockCaptureForUpdate(client, restaurantId, dishId, captureId);
      if (!captureRow) return { commit: false, value: { kind: "not_found" } };
      if (captureRow.status !== "submitted")
        return { commit: false, value: { kind: "not_submitted" } };

      const existingJobResult = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND capture_id = $2 FOR UPDATE`,
        [restaurantId, captureId],
      );
      const existingJob = existingJobResult.rows[0];
      if (existingJob && (existingJob.status === "queued" || existingJob.status === "processing")) {
        return { commit: false, value: { kind: "in_progress" } };
      }

      let jobRow: JobRow;
      if (existingJob) {
        assertValidCaptureJobTransition(existingJob.status, "queued");
        const updatedJobResult = await client.query<JobRow>(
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
        if (updatedJobResult.rowCount !== 1) {
          return { commit: false, value: { kind: "in_progress" } };
        }
        jobRow = updatedJobResult.rows[0]!;
      } else {
        const inserted = await client.query<JobRow>(
          `INSERT INTO capture_processing_jobs (
             restaurant_id, dish_id, capture_id, status, attempt_count, max_attempts
           ) VALUES ($1, $2, $3, 'queued', 0, $4)
           RETURNING ${JOB_COLUMNS}`,
          [restaurantId, dishId, captureId, CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS],
        );
        jobRow = inserted.rows[0]!;
      }

      const payload = captureProcessingJobPayloadSchema.parse({
        jobId: jobRow.id,
        captureId: captureRow.id,
        dishId: captureRow.dish_id,
        restaurantId: captureRow.restaurant_id,
        protocolVersion: captureRow.protocol_version,
      });

      const outboxResult = await client.query<OutboxRow>(
        `INSERT INTO capture_outbox_events (
           restaurant_id, aggregate_type, aggregate_id, event_type, payload, status, max_attempts, traceparent
         ) VALUES ($1, 'capture_processing_job', $2, $3, $4::jsonb, 'pending', $5, $6)
         ON CONFLICT (aggregate_id, event_type) DO UPDATE SET
           payload = EXCLUDED.payload,
           traceparent = EXCLUDED.traceparent,
           status = 'pending',
           attempts = 0,
           next_attempt_at = now(),
           published_at = NULL,
           last_error = NULL,
           updated_at = now()
         RETURNING ${OUTBOX_COLUMNS}`,
        [
          restaurantId,
          jobRow.id,
          CAPTURE_OUTBOX_EVENT_TYPE,
          JSON.stringify(payload),
          CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
          this.currentTraceparent(),
        ],
      );

      const [photos, artifact] = await Promise.all([
        loadCapturePhotos(client, restaurantId, captureId),
        loadLatestModelArtifact(client, restaurantId, captureId),
      ]);

      return {
        commit: true,
        value: {
          kind: "requeued",
          capture: mapCaptureRow(captureRow, photos, mapJobRow(jobRow, artifact)),
          outboxEvent: mapOutboxRow(outboxResult.rows[0]!),
        },
      };
    });
  }
}
