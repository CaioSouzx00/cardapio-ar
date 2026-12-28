import type { Pool, PoolClient } from "pg";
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
  CaptureModelArtifact,
  CaptureProcessingJob,
  CaptureRepository,
  DeletePhotoResult,
  DishCapture,
  DishCapturePhoto,
  DishProcessingStatus,
  ReprocessCaptureResult,
  SubmitCaptureResult,
  UpsertCapturePhotoRecord,
  UpsertPhotoResult,
} from "../domain/capture.js";
import {
  CAPTURE_COLUMNS,
  JOB_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_JOIN,
  OUTBOX_COLUMNS,
  PHOTO_COLUMNS,
  mapCaptureRow,
  mapJobRow,
  mapModelArtifactRow,
  mapOutboxRow,
  mapPhotoRow,
  type CaptureRow,
  type JobRow,
  type ModelArtifactRow,
  type OutboxRow,
  type PhotoRow,
} from "./capture-row-mapper.js";

export class PostgresCaptureRepository implements CaptureRepository {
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

  private async loadPhotos(
    client: Pool | PoolClient,
    restaurantId: string,
    captureId: string,
  ): Promise<DishCapturePhoto[]> {
    const result = await client.query<PhotoRow>(
      `SELECT ${PHOTO_COLUMNS} FROM dish_capture_photos WHERE restaurant_id = $1 AND capture_id = $2 ORDER BY angle_group, slot_index, created_at`,
      [restaurantId, captureId],
    );
    return result.rows.map(mapPhotoRow);
  }

  private async loadLatestModelArtifact(
    client: Pool | PoolClient,
    restaurantId: string,
    captureId: string,
  ): Promise<CaptureModelArtifact | null> {
    const result = await client.query<ModelArtifactRow>(
      `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
       ${MODEL_ARTIFACT_ENRICHED_JOIN}
       WHERE a.restaurant_id = $1 AND a.capture_id = $2
       ORDER BY a.artifact_version DESC
       LIMIT 1`,
      [restaurantId, captureId],
    );
    return result.rows[0] ? mapModelArtifactRow(result.rows[0]) : null;
  }

  private async loadJob(
    client: Pool | PoolClient,
    restaurantId: string,
    captureId: string,
  ): Promise<CaptureProcessingJob | null> {
    const [result, artifact] = await Promise.all([
      client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND capture_id = $2`,
        [restaurantId, captureId],
      ),
      this.loadLatestModelArtifact(client, restaurantId, captureId),
    ]);
    return result.rows[0] ? mapJobRow(result.rows[0], artifact) : null;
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
      this.loadLatestModelArtifact(client, captureRow.restaurant_id, captureRow.id),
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
         restaurant_id, aggregate_type, aggregate_id, event_type, payload, status, max_attempts
       ) VALUES ($1, 'capture_processing_job', $2, $3, $4::jsonb, 'pending', $5)
       ON CONFLICT (aggregate_id, event_type) DO NOTHING`,
      [
        captureRow.restaurant_id,
        job.id,
        CAPTURE_OUTBOX_EVENT_TYPE,
        JSON.stringify(payload),
        CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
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

  async dishExists(restaurantId: string, dishId: string): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM dishes WHERE restaurant_id = $1 AND id = $2",
      [restaurantId, dishId],
    );
    return result.rowCount === 1;
  }

  async listByDish(restaurantId: string, dishId: string): Promise<DishCapture[]> {
    const capturesResult = await this.pool.query<CaptureRow>(
      `SELECT ${CAPTURE_COLUMNS} FROM dish_captures WHERE restaurant_id = $1 AND dish_id = $2 ORDER BY created_at DESC`,
      [restaurantId, dishId],
    );
    if (capturesResult.rows.length === 0) return [];

    const [photosResult, jobsResult, artifactsResult] = await Promise.all([
      this.pool.query<PhotoRow>(
        `SELECT ${PHOTO_COLUMNS} FROM dish_capture_photos WHERE restaurant_id = $1 AND dish_id = $2 ORDER BY angle_group, slot_index, created_at`,
        [restaurantId, dishId],
      ),
      this.pool.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND dish_id = $2`,
        [restaurantId, dishId],
      ),
      this.pool.query<ModelArtifactRow>(
        `SELECT DISTINCT ON (a.capture_id) ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
         ${MODEL_ARTIFACT_ENRICHED_JOIN}
         WHERE a.restaurant_id = $1 AND a.dish_id = $2
         ORDER BY a.capture_id, a.artifact_version DESC`,
        [restaurantId, dishId],
      ),
    ]);

    const photosByCapture = new Map<string, DishCapturePhoto[]>();
    for (const row of photosResult.rows) {
      const list = photosByCapture.get(row.capture_id) ?? [];
      list.push(mapPhotoRow(row));
      photosByCapture.set(row.capture_id, list);
    }

    const artifactsByCapture = new Map<string, CaptureModelArtifact>();
    for (const row of artifactsResult.rows) {
      artifactsByCapture.set(row.capture_id, mapModelArtifactRow(row));
    }

    const jobsByCapture = new Map<string, CaptureProcessingJob>();
    for (const row of jobsResult.rows) {
      jobsByCapture.set(
        row.capture_id,
        mapJobRow(row, artifactsByCapture.get(row.capture_id) ?? null),
      );
    }

    return capturesResult.rows.map((row) =>
      mapCaptureRow(row, photosByCapture.get(row.id) ?? [], jobsByCapture.get(row.id) ?? null),
    );
  }

  async listDishProcessingStatuses(restaurantId: string): Promise<DishProcessingStatus[]> {
    const dishesResult = await this.pool.query<{ id: string }>(
      "SELECT id FROM dishes WHERE restaurant_id = $1 ORDER BY category, sort_order, created_at, id",
      [restaurantId],
    );
    if (dishesResult.rows.length === 0) return [];

    const latestCapturesResult = await this.pool.query<CaptureRow>(
      `SELECT DISTINCT ON (dish_id) ${CAPTURE_COLUMNS}
       FROM dish_captures
       WHERE restaurant_id = $1
       ORDER BY dish_id, (status = 'submitted') DESC, submitted_at DESC NULLS LAST, created_at DESC`,
      [restaurantId],
    );

    const captureByDish = new Map<string, CaptureRow>();
    const captureIds: string[] = [];
    for (const row of latestCapturesResult.rows) {
      captureByDish.set(row.dish_id, row);
      captureIds.push(row.id);
    }

    const photoCountsByCapture = new Map<string, number>();
    const jobsByCapture = new Map<string, CaptureProcessingJob>();

    if (captureIds.length > 0) {
      const [countsResult, jobsResult, artifactsResult] = await Promise.all([
        this.pool.query<{ capture_id: string; photo_count: number }>(
          `SELECT capture_id, COUNT(*)::int AS photo_count
           FROM dish_capture_photos
           WHERE restaurant_id = $1 AND capture_id = ANY($2::uuid[])
           GROUP BY capture_id`,
          [restaurantId, captureIds],
        ),
        this.pool.query<JobRow>(
          `SELECT ${JOB_COLUMNS}
           FROM capture_processing_jobs
           WHERE restaurant_id = $1 AND capture_id = ANY($2::uuid[])`,
          [restaurantId, captureIds],
        ),
        this.pool.query<ModelArtifactRow>(
          `SELECT DISTINCT ON (a.capture_id) ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
           ${MODEL_ARTIFACT_ENRICHED_JOIN}
           WHERE a.restaurant_id = $1 AND a.capture_id = ANY($2::uuid[])
           ORDER BY a.capture_id, a.artifact_version DESC`,
          [restaurantId, captureIds],
        ),
      ]);

      for (const row of countsResult.rows) {
        photoCountsByCapture.set(row.capture_id, row.photo_count);
      }

      const artifactsByCapture = new Map<string, CaptureModelArtifact>();
      for (const row of artifactsResult.rows) {
        artifactsByCapture.set(row.capture_id, mapModelArtifactRow(row));
      }

      for (const row of jobsResult.rows) {
        jobsByCapture.set(
          row.capture_id,
          mapJobRow(row, artifactsByCapture.get(row.capture_id) ?? null),
        );
      }
    }

    return dishesResult.rows.map((dish) => {
      const latest = captureByDish.get(dish.id);
      if (!latest) {
        return {
          dishId: dish.id,
          latestCaptureId: null,
          captureStatus: null,
          photoCount: 0,
          processingJob: null,
        };
      }
      return {
        dishId: dish.id,
        latestCaptureId: latest.id,
        captureStatus: latest.status,
        photoCount: photoCountsByCapture.get(latest.id) ?? 0,
        processingJob: jobsByCapture.get(latest.id) ?? null,
      };
    });
  }

  async findDishProcessingStatus(
    restaurantId: string,
    dishId: string,
  ): Promise<DishProcessingStatus | null> {
    const exists = await this.dishExists(restaurantId, dishId);
    if (!exists) return null;

    const captureResult = await this.pool.query<CaptureRow>(
      `SELECT ${CAPTURE_COLUMNS}
       FROM dish_captures
       WHERE restaurant_id = $1 AND dish_id = $2
       ORDER BY (status = 'submitted') DESC, submitted_at DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [restaurantId, dishId],
    );
    const latest = captureResult.rows[0];
    if (!latest) {
      return {
        dishId,
        latestCaptureId: null,
        captureStatus: null,
        photoCount: 0,
        processingJob: null,
      };
    }

    const [countResult, job] = await Promise.all([
      this.pool.query<{ photo_count: number }>(
        `SELECT COUNT(*)::int AS photo_count
         FROM dish_capture_photos
         WHERE restaurant_id = $1 AND capture_id = $2`,
        [restaurantId, latest.id],
      ),
      this.loadJob(this.pool, restaurantId, latest.id),
    ]);

    return {
      dishId,
      latestCaptureId: latest.id,
      captureStatus: latest.status,
      photoCount: countResult.rows[0]?.photo_count ?? 0,
      processingJob: job,
    };
  }

  async findById(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<DishCapture | null> {
    const result = await this.pool.query<CaptureRow>(
      `SELECT ${CAPTURE_COLUMNS} FROM dish_captures WHERE restaurant_id = $1 AND dish_id = $2 AND id = $3`,
      [restaurantId, dishId, captureId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const [photos, job] = await Promise.all([
      this.loadPhotos(this.pool, restaurantId, row.id),
      this.loadJob(this.pool, restaurantId, row.id),
    ]);
    return mapCaptureRow(row, photos, job);
  }

  async findProcessingJob(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureProcessingJob | null> {
    const result = await this.pool.query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM capture_processing_jobs WHERE restaurant_id = $1 AND dish_id = $2 AND capture_id = $3`,
      [restaurantId, dishId, captureId],
    );
    if (!result.rows[0]) return null;
    const artifact = await this.loadLatestModelArtifact(this.pool, restaurantId, captureId);
    return mapJobRow(result.rows[0], artifact);
  }

  async findModelArtifact(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureModelArtifact | null> {
    const result = await this.pool.query<ModelArtifactRow>(
      `SELECT ${MODEL_ARTIFACT_ENRICHED_COLUMNS}
       ${MODEL_ARTIFACT_ENRICHED_JOIN}
       WHERE a.restaurant_id = $1 AND a.dish_id = $2 AND a.capture_id = $3
       ORDER BY a.artifact_version DESC
       LIMIT 1`,
      [restaurantId, dishId, captureId],
    );
    return result.rows[0] ? mapModelArtifactRow(result.rows[0]) : null;
  }

  async createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture | null> {
    return this.withTransaction<DishCapture | null>(async (client) => {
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
        value: mapCaptureRow(draftRow, await this.loadPhotos(client, restaurantId, draftRow.id)),
      };
    });
  }

  async upsertDraftPhoto(input: UpsertCapturePhotoRecord): Promise<UpsertPhotoResult> {
    return this.withTransaction<UpsertPhotoResult>(async (client) => {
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
            await this.loadPhotos(client, input.restaurantId, input.captureId),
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
    return this.withTransaction<DeletePhotoResult>(async (client) => {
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
            await this.loadPhotos(client, restaurantId, captureId),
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
    return this.withTransaction<SubmitCaptureResult>(async (client) => {
      const captureRow = await this.lockCaptureForUpdate(client, restaurantId, dishId, captureId);
      if (!captureRow) return { commit: false, value: { kind: "not_found" } };
      if (captureRow.status === "archived") return { commit: false, value: { kind: "locked" } };

      const photos = await this.loadPhotos(client, restaurantId, captureId);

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
    return this.withTransaction<ReprocessCaptureResult>(async (client) => {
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
          restaurantId,
          jobRow.id,
          CAPTURE_OUTBOX_EVENT_TYPE,
          JSON.stringify(payload),
          CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
        ],
      );

      const [photos, artifact] = await Promise.all([
        this.loadPhotos(client, restaurantId, captureId),
        this.loadLatestModelArtifact(client, restaurantId, captureId),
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

  async findPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    photoId: string,
  ): Promise<DishCapturePhoto | null> {
    const result = await this.pool.query<PhotoRow>(
      `SELECT ${PHOTO_COLUMNS} FROM dish_capture_photos WHERE restaurant_id = $1 AND dish_id = $2 AND capture_id = $3 AND id = $4`,
      [restaurantId, dishId, captureId, photoId],
    );
    return result.rows[0] ? mapPhotoRow(result.rows[0]) : null;
  }
}
