import type { Pool, PoolClient } from "pg";
import { CAPTURE_PROTOCOL_RULES, evaluateCaptureProtocol } from "@cardapio/contracts";
import type {
  CaptureRepository,
  DeletePhotoResult,
  DishCapture,
  DishCapturePhoto,
  SubmitCaptureResult,
  UpsertCapturePhotoRecord,
  UpsertPhotoResult,
} from "../domain/capture.js";
import {
  CAPTURE_COLUMNS,
  PHOTO_COLUMNS,
  mapCaptureRow,
  mapPhotoRow,
  type CaptureRow,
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

    const photosResult = await this.pool.query<PhotoRow>(
      `SELECT ${PHOTO_COLUMNS} FROM dish_capture_photos WHERE restaurant_id = $1 AND dish_id = $2 ORDER BY angle_group, slot_index, created_at`,
      [restaurantId, dishId],
    );
    const photosByCapture = new Map<string, DishCapturePhoto[]>();
    for (const row of photosResult.rows) {
      const list = photosByCapture.get(row.capture_id) ?? [];
      list.push(mapPhotoRow(row));
      photosByCapture.set(row.capture_id, list);
    }
    return capturesResult.rows.map((row) => mapCaptureRow(row, photosByCapture.get(row.id) ?? []));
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
    return row ? mapCaptureRow(row, await this.loadPhotos(this.pool, restaurantId, row.id)) : null;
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
      if (captureRow.status !== "draft")
        return { commit: false, value: { kind: "already_submitted" } };

      const photos = await this.loadPhotos(client, restaurantId, captureId);
      const validation = evaluateCaptureProtocol(
        photos.map((p) => ({
          slotKey: p.slotKey,
          angleGroup: p.angleGroup,
          width: p.width,
          height: p.height,
        })),
      );
      if (!validation.complete) return { commit: false, value: { kind: "incomplete", validation } };

      const submitted = await client.query<CaptureRow>(
        `UPDATE dish_captures SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE restaurant_id = $1 AND id = $2 RETURNING ${CAPTURE_COLUMNS}`,
        [restaurantId, captureId],
      );
      return {
        commit: true,
        value: { kind: "submitted", capture: mapCaptureRow(submitted.rows[0]!, photos) },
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
