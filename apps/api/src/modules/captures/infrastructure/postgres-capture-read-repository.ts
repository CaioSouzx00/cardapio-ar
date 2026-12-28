import type { Pool } from "pg";
import type {
  CaptureModelArtifact,
  CaptureProcessingJob,
  CaptureReadRepository,
  DishCapture,
  DishCapturePhoto,
  DishProcessingStatus,
} from "../domain/capture.js";
import {
  JOB_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_COLUMNS,
  MODEL_ARTIFACT_ENRICHED_JOIN,
  mapModelArtifactRow,
  type JobRow,
  type ModelArtifactRow,
} from "../../../shared/db/capture-artifact-mapper.js";
import {
  CAPTURE_COLUMNS,
  PHOTO_COLUMNS,
  loadCaptureJob,
  loadCapturePhotos,
  loadLatestModelArtifact,
  mapCaptureRow,
  mapJobRow,
  mapPhotoRow,
  type CaptureRow,
  type PhotoRow,
} from "./capture-row-mapper.js";

export class PostgresCaptureReadRepository implements CaptureReadRepository {
  constructor(private readonly pool: Pool) {}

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
      loadCaptureJob(this.pool, restaurantId, latest.id),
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
      loadCapturePhotos(this.pool, restaurantId, row.id),
      loadCaptureJob(this.pool, restaurantId, row.id),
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
    const artifact = await loadLatestModelArtifact(this.pool, restaurantId, captureId);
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
