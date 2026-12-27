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
  created_at: Date;
  updated_at: Date;
};
const columns =
  "id, restaurant_id, name, description, price_cents, category, active, cover_image_url, created_at, updated_at";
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresDishRepository implements DishRepository {
  constructor(private readonly pool: Pool) {}
  async list(restaurantId: string, activeOnly: boolean, category?: DishCategory): Promise<Dish[]> {
    const result = await this.pool.query<Row>({
      name: "dish_list_by_restaurant",
      text: `SELECT ${columns} FROM dishes WHERE restaurant_id = $1 AND ($2::boolean = FALSE OR active = TRUE) AND ($3::text IS NULL OR category = $3) ORDER BY category, sort_order, created_at, id`,
      values: [restaurantId, activeOnly, category ?? null],
    });
    return result.rows.map(map);
  }
  async findById(restaurantId: string, id: string): Promise<Dish | null> {
    const result = await this.pool.query<Row>({
      name: "dish_find_by_id",
      text: `SELECT ${columns} FROM dishes WHERE restaurant_id = $1 AND id = $2`,
      values: [restaurantId, id],
    });
    return result.rows[0] ? map(result.rows[0]) : null;
  }
  async create(restaurantId: string, input: DishInput): Promise<Dish> {
    const result = await this.pool.query<Row>(
      `INSERT INTO dishes (restaurant_id, name, description, price_cents, category, cover_image_url) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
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
      `UPDATE dishes SET name=$3, description=$4, price_cents=$5, category=$6, cover_image_url=$7, updated_at=now() WHERE restaurant_id=$1 AND id=$2 RETURNING ${columns}`,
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
    const result = await this.pool.query(
      `UPDATE dishes SET active=FALSE, updated_at=now() WHERE restaurant_id=$1 AND id=$2 AND active=TRUE`,
      [restaurantId, id],
    );
    if (result.rowCount) return "deactivated";
    const existing = await this.findById(restaurantId, id);
    return existing ? "already_inactive" : "not_found";
  }
}
