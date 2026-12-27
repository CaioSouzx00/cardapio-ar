import type { Pool } from "pg";
import type { DishCategory } from "@cardapio/contracts";
import type { DiningTable, TableRepository } from "../domain/table.js";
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
    const r = await this.pool.query<Row>(
      `SELECT ${cols} FROM dining_tables WHERE restaurant_id=$1 ORDER BY created_at,id`,
      [restaurantId],
    );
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
      `UPDATE dining_tables SET active=$3,updated_at=now() WHERE restaurant_id=$1 AND id=$2 RETURNING ${cols}`,
      [restaurantId, id, active],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  async rotateToken(restaurantId: string, id: string, token: string) {
    const r = await this.pool.query<Row>(
      `UPDATE dining_tables SET public_token=$3,updated_at=now() WHERE restaurant_id=$1 AND id=$2 RETURNING ${cols}`,
      [restaurantId, id, token],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  async resolve(token: string) {
    const r = await this.pool.query<{
      restaurant_name: string;
      table_name: string;
      version: Date;
      id: string;
      name: string;
      description: string;
      price_cents: number;
      category: DishCategory;
      cover_image_url: string | null;
    }>(
      `SELECT r.name AS restaurant_name,t.name AS table_name,GREATEST(t.updated_at,MAX(d.updated_at) OVER()) AS version,d.id,d.name,d.description,d.price_cents,d.category,d.cover_image_url FROM dining_tables t JOIN restaurants r ON r.id=t.restaurant_id JOIN dishes d ON d.restaurant_id=t.restaurant_id WHERE t.public_token=$1 AND t.active=TRUE AND d.active=TRUE ORDER BY d.category,d.sort_order,d.created_at,d.id LIMIT 100`,
      [token],
    );
    const first = r.rows[0];
    if (!first) {
      const valid = await this.pool.query(
        "SELECT r.name,t.name AS table_name,t.updated_at AS version FROM dining_tables t JOIN restaurants r ON r.id=t.restaurant_id WHERE t.public_token=$1 AND t.active=TRUE",
        [token],
      );
      return valid.rows[0]
        ? {
            restaurantName: String(valid.rows[0].name),
            tableName: String(valid.rows[0].table_name),
            version: (valid.rows[0].version as Date).toISOString(),
            dishes: [],
          }
        : null;
    }
    return {
      restaurantName: first.restaurant_name,
      tableName: first.table_name,
      version: first.version.toISOString(),
      dishes: r.rows.map((d) => ({
        id: d.id,
        name: d.name,
        description: d.description.slice(0, 320),
        priceCents: d.price_cents,
        category: d.category,
        coverImageUrl: publicImageUrl(d.cover_image_url),
      })),
    };
  }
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
