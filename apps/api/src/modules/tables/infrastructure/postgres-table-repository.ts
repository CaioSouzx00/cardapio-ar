import type { Pool } from "pg";
import {
  modelDimensionsSchema,
  type DishCategory,
  type PublicDishModelDto,
} from "@cardapio/contracts";
import type { DiningTable, PublicMenuModelAsset, TableRepository } from "../domain/table.js";

type Row = {
  id: string;
  restaurant_id: string;
  name: string;
  public_token: string;
  active: boolean;
  created_at: Date;
  updated_at: Date;
};

const cols = "id, restaurant_id, name, public_token, active, created_at, updated_at";
const map = (r: Row): DiningTable => ({
  id: r.id,
  restaurantId: r.restaurant_id,
  name: r.name,
  token: r.public_token,
  active: r.active,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class PostgresTableRepository implements TableRepository {
  constructor(private readonly pool: Pool) {}

  async list(restaurantId: string) {
    const r = await this.pool.query<Row>({
      name: "table_list_by_restaurant",
      text: `SELECT ${cols} FROM dining_tables WHERE restaurant_id=$1 ORDER BY created_at,id`,
      values: [restaurantId],
    });
    return r.rows.map(map);
  }

  async create(restaurantId: string, name: string, token: string) {
    const r = await this.pool.query<Row>(
      `INSERT INTO dining_tables (restaurant_id,name,public_token) VALUES ($1,$2,$3) RETURNING ${cols}`,
      [restaurantId, name, token],
    );
    return map(r.rows[0]!);
  }

  async setActive(restaurantId: string, id: string, active: boolean) {
    const r = await this.pool.query<Row>(
      `WITH updated AS (
         UPDATE dining_tables
            SET active = $3, updated_at = now()
          WHERE restaurant_id = $1 AND id = $2
         RETURNING ${cols}
       ),
       bumped AS (
         UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1
            AND EXISTS (SELECT 1 FROM updated)
       )
       SELECT ${cols} FROM updated`,
      [restaurantId, id, active],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }

  async rotateToken(restaurantId: string, id: string, token: string) {
    const r = await this.pool.query<Row>(
      `WITH updated AS (
         UPDATE dining_tables
            SET public_token = $3, updated_at = now()
          WHERE restaurant_id = $1 AND id = $2
         RETURNING ${cols}
       ),
       bumped AS (
         UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1
            AND EXISTS (SELECT 1 FROM updated)
       )
       SELECT ${cols} FROM updated`,
      [restaurantId, id, token],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }

  async resolve(token: string) {
    const r = await this.pool.query<{
      restaurant_id: string;
      restaurant_name: string;
      menu_cache_version: string | number;
      table_name: string;
      version: Date;
      id: string | null;
      name: string | null;
      description: string | null;
      price_cents: number | null;
      category: DishCategory | null;
      cover_image_url: string | null;
      published_model_artifact_id: string | null;
      published_model_version: number | null;
      published_model_sha256_hex: string | null;
      published_model_byte_size: number | null;
      published_model_dimensions: unknown;
      published_model_eligible: boolean | null;
      published_model_validation_status: string | null;
      published_model_published_at: Date | null;
      published_model_review_status: string | null;
    }>({
      name: "table_resolve_public_menu",
      text: `SELECT r.id AS restaurant_id,
                    r.name AS restaurant_name,
                    r.menu_cache_version,
                    t.name AS table_name,
                    GREATEST(t.updated_at, COALESCE(MAX(d.updated_at) OVER(), t.updated_at)) AS version,
                    d.id,
                    d.name,
                    d.description,
                    d.price_cents,
                    d.category,
                    d.cover_image_url,
                    d.published_model_artifact_id,
                    pma.artifact_version AS published_model_version,
                    pma.sha256_hex AS published_model_sha256_hex,
                    pma.byte_size AS published_model_byte_size,
                    pma.dimensions AS published_model_dimensions,
                    pma.eligible_for_publish AS published_model_eligible,
                    pma.validation_status AS published_model_validation_status,
                    pma.published_at AS published_model_published_at,
                    cmr.review_status AS published_model_review_status
             FROM dining_tables t
             JOIN restaurants r ON r.id = t.restaurant_id
             LEFT JOIN dishes d ON d.restaurant_id = t.restaurant_id AND d.active = TRUE
             LEFT JOIN capture_model_artifacts pma
               ON pma.id = d.published_model_artifact_id
              AND pma.restaurant_id = d.restaurant_id
              AND pma.dish_id = d.id
             LEFT JOIN capture_model_reviews cmr
               ON cmr.artifact_id = pma.id
              AND cmr.restaurant_id = pma.restaurant_id
              AND cmr.dish_id = pma.dish_id
             WHERE t.public_token = $1 AND t.active = TRUE
             ORDER BY d.category, d.sort_order, d.created_at, d.id
             LIMIT 100`,
      values: [token],
    });
    const first = r.rows[0];
    if (!first) return null;

    const version = `${first.version.toISOString()}:v${String(first.menu_cache_version)}`;
    if (first.id === null) {
      return {
        restaurantId: first.restaurant_id,
        restaurantName: first.restaurant_name,
        tableName: first.table_name,
        version,
        dishes: [],
      };
    }

    return {
      restaurantId: first.restaurant_id,
      restaurantName: first.restaurant_name,
      tableName: first.table_name,
      version,
      dishes: r.rows
        .filter((d): d is typeof d & { id: string; name: string; category: DishCategory } =>
          Boolean(d.id && d.name && d.category),
        )
        .map((d) => ({
          id: d.id,
          name: d.name,
          description: (d.description ?? "").slice(0, 320),
          priceCents: d.price_cents ?? 0,
          category: d.category,
          coverImageUrl: publicImageUrl(d.cover_image_url),
          publishedModel: mapPublicDishModel(token, d),
        })),
    };
  }

  async resolveModel(token: string, artifactId: string): Promise<PublicMenuModelAsset | null> {
    const r = await this.pool.query<{
      artifact_id: string;
      artifact_version: number;
      storage_key: string;
      sha256_hex: string;
      byte_size: number;
    }>({
      name: "table_resolve_public_model_asset",
      text: `SELECT a.id AS artifact_id,
                    a.artifact_version,
                    a.storage_key,
                    a.sha256_hex,
                    a.byte_size
             FROM dining_tables t
             JOIN dishes d
               ON d.restaurant_id = t.restaurant_id
              AND d.active = TRUE
              AND d.published_model_artifact_id IS NOT NULL
             JOIN capture_model_artifacts a
               ON a.restaurant_id = d.restaurant_id
              AND a.dish_id = d.id
              AND a.id = $2
             LEFT JOIN capture_model_reviews cmr
               ON cmr.restaurant_id = a.restaurant_id
              AND cmr.dish_id = a.dish_id
              AND cmr.artifact_id = a.id
             WHERE t.public_token = $1
               AND t.active = TRUE
               AND a.eligible_for_publish = TRUE
               AND a.validation_status = 'passed'
               AND a.published_at IS NOT NULL
               AND COALESCE(cmr.review_status, 'approved') <> 'rejected'
             LIMIT 1`,
      values: [token, artifactId],
    });
    const row = r.rows[0];
    if (!row) return null;
    return {
      artifactId: row.artifact_id,
      artifactVersion: row.artifact_version,
      storageKey: row.storage_key,
      sha256Hex: row.sha256_hex,
      byteSize: row.byte_size,
    };
  }
}

function mapPublicDishModel(
  token: string,
  row: {
    published_model_artifact_id: string | null;
    published_model_version: number | null;
    published_model_sha256_hex: string | null;
    published_model_byte_size: number | null;
    published_model_dimensions: unknown;
    published_model_eligible: boolean | null;
    published_model_validation_status: string | null;
    published_model_published_at: Date | null;
    published_model_review_status: string | null;
  },
): PublicDishModelDto | null {
  if (
    !row.published_model_artifact_id ||
    row.published_model_version === null ||
    !row.published_model_sha256_hex ||
    row.published_model_byte_size === null ||
    row.published_model_eligible !== true ||
    row.published_model_validation_status !== "passed" ||
    row.published_model_published_at === null ||
    row.published_model_review_status === "rejected"
  ) {
    return null;
  }

  const parsedDimensions = modelDimensionsSchema.safeParse(row.published_model_dimensions);
  if (!parsedDimensions.success) return null;

  return {
    artifactId: row.published_model_artifact_id,
    artifactVersion: row.published_model_version,
    sha256Hex: row.published_model_sha256_hex,
    byteSize: row.published_model_byte_size,
    dimensions: parsedDimensions.data,
    url: `/api/public/tables/${encodeURIComponent(token)}/models/${encodeURIComponent(row.published_model_artifact_id)}`,
  };
}

function publicImageUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hostname === "localhost" ||
      url.hostname.endsWith(".local") ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1"
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}
