import type { Pool } from "pg";
import type { DishCategory, DishInput } from "@cardapio/contracts";
import type { Dish, DishRepository } from "../domain/dish.js";

type Row = {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  price_cents: number;
  category: DishCategory;
  active: boolean;
  cover_image_url: string | null;
  published_model_artifact_id: string | null;
  published_model_version: number | null;
  created_at: Date;
  updated_at: Date;
};

const baseColumns =
  "d.id, d.restaurant_id, d.name, d.description, d.price_cents, d.category, d.active, d.cover_image_url, d.published_model_artifact_id, pma.artifact_version AS published_model_version, d.created_at, d.updated_at";

function map(row: Row): Dish {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    name: row.name,
    description: row.description,
    priceCents: row.price_cents,
    category: row.category,
    active: row.active,
    coverImageUrl: row.cover_image_url,
    publishedModelArtifactId: row.published_model_artifact_id,
    publishedModelVersion: row.published_model_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresDishRepository implements DishRepository {
  constructor(private readonly pool: Pool) {}

  async list(restaurantId: string, activeOnly: boolean, category?: DishCategory): Promise<Dish[]> {
    const result = await this.pool.query<Row>({
      name: "dish_list_by_restaurant",
      text: `SELECT ${baseColumns}
             FROM dishes d
             LEFT JOIN capture_model_artifacts pma
               ON pma.id = d.published_model_artifact_id
              AND pma.restaurant_id = d.restaurant_id
              AND pma.dish_id = d.id
             WHERE d.restaurant_id = $1
               AND ($2::boolean = FALSE OR d.active = TRUE)
               AND ($3::text IS NULL OR d.category = $3)
             ORDER BY d.category, d.sort_order, d.created_at, d.id`,
      values: [restaurantId, activeOnly, category ?? null],
    });
    return result.rows.map(map);
  }

  async findById(restaurantId: string, id: string): Promise<Dish | null> {
    const result = await this.pool.query<Row>({
      name: "dish_find_by_id",
      text: `SELECT ${baseColumns}
             FROM dishes d
             LEFT JOIN capture_model_artifacts pma
               ON pma.id = d.published_model_artifact_id
              AND pma.restaurant_id = d.restaurant_id
              AND pma.dish_id = d.id
             WHERE d.restaurant_id = $1 AND d.id = $2`,
      values: [restaurantId, id],
    });
    return result.rows[0] ? map(result.rows[0]) : null;
  }

  async create(restaurantId: string, input: DishInput): Promise<Dish> {
    const result = await this.pool.query<Row>(
      `WITH inserted AS (
         INSERT INTO dishes (restaurant_id, name, description, price_cents, category, cover_image_url)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, restaurant_id, name, description, price_cents, category, active, cover_image_url, published_model_artifact_id, created_at, updated_at
       ),
       bumped AS (
         UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1
       )
       SELECT i.id, i.restaurant_id, i.name, i.description, i.price_cents, i.category, i.active,
              i.cover_image_url, i.published_model_artifact_id, NULL::integer AS published_model_version,
              i.created_at, i.updated_at
       FROM inserted i`,
      [
        restaurantId,
        input.name,
        input.description,
        input.priceCents,
        input.category,
        input.coverImageUrl,
      ],
    );
    return map(result.rows[0]!);
  }

  async update(restaurantId: string, id: string, input: DishInput): Promise<Dish | null> {
    const result = await this.pool.query<Row>(
      `WITH updated AS (
         UPDATE dishes
            SET name = $3,
                description = $4,
                price_cents = $5,
                category = $6,
                cover_image_url = $7,
                updated_at = now()
          WHERE restaurant_id = $1 AND id = $2
         RETURNING id, restaurant_id, name, description, price_cents, category, active, cover_image_url, published_model_artifact_id, created_at, updated_at
       ),
       bumped AS (
         UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1
            AND EXISTS (SELECT 1 FROM updated)
       )
       SELECT u.id, u.restaurant_id, u.name, u.description, u.price_cents, u.category, u.active,
              u.cover_image_url, u.published_model_artifact_id, pma.artifact_version AS published_model_version,
              u.created_at, u.updated_at
       FROM updated u
       LEFT JOIN capture_model_artifacts pma
         ON pma.id = u.published_model_artifact_id
        AND pma.restaurant_id = u.restaurant_id
        AND pma.dish_id = u.id`,
      [
        restaurantId,
        id,
        input.name,
        input.description,
        input.priceCents,
        input.category,
        input.coverImageUrl,
      ],
    );
    return result.rows[0] ? map(result.rows[0]) : null;
  }

  async deactivate(
    restaurantId: string,
    id: string,
  ): Promise<"deactivated" | "already_inactive" | "not_found"> {
    const result = await this.pool.query<{ count: number }>(
      `WITH deactivated AS (
         UPDATE dishes
            SET active = FALSE, updated_at = now()
          WHERE restaurant_id = $1 AND id = $2 AND active = TRUE
         RETURNING id
       ),
       bumped AS (
         UPDATE restaurants
            SET menu_cache_version = menu_cache_version + 1
          WHERE id = $1
            AND EXISTS (SELECT 1 FROM deactivated)
       )
       SELECT COUNT(*)::int AS count FROM deactivated`,
      [restaurantId, id],
    );
    if ((result.rows[0]?.count ?? 0) > 0) return "deactivated";
    const existing = await this.findById(restaurantId, id);
    return existing ? "already_inactive" : "not_found";
  }
}
