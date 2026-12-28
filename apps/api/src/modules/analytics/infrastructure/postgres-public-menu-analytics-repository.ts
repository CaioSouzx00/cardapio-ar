import type { Pool } from "pg";
import type {
  PublicMenuAnalyticsContext,
  PublicMenuAnalyticsRepository,
  PublicMenuAnalyticsRow,
} from "../domain/public-menu-analytics.js";
import type { PublicMenuAnalyticsEventInput, ViewerFallbackCategory } from "@cardapio/contracts";

type AggregateRow = {
  day: string;
  table_id: string;
  dish_id: string | null;
  event_name: PublicMenuAnalyticsRow["eventName"];
  fallback_category: ViewerFallbackCategory | null;
  event_count: number;
};

export class PostgresPublicMenuAnalyticsRepository implements PublicMenuAnalyticsRepository {
  constructor(private readonly pool: Pool) {}

  async record(
    context: PublicMenuAnalyticsContext,
    event: PublicMenuAnalyticsEventInput,
  ): Promise<boolean> {
    const result = await this.pool.query<{ inserted: boolean }>(
      `INSERT INTO public_menu_analytics_events
         (table_id, restaurant_id, event_id, schema_version, event_name, dish_id, fallback_category)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (table_id, event_id) DO NOTHING
       RETURNING TRUE AS inserted`,
      [
        context.tableId,
        context.restaurantId,
        event.eventId,
        event.schemaVersion,
        event.eventName,
        event.dishId ?? null,
        event.fallbackCategory ?? null,
      ],
    );
    return result.rowCount === 1;
  }

  async aggregate(restaurantId: string, from: Date, toExclusive: Date) {
    const result = await this.pool.query<AggregateRow>(
      `SELECT to_char(date_trunc('day', occurred_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
              table_id::text AS table_id,
              dish_id::text AS dish_id,
              event_name,
              fallback_category,
              COUNT(*)::int AS event_count
         FROM public_menu_analytics_events
        WHERE restaurant_id = $1
          AND occurred_at >= $2
          AND occurred_at < $3
        GROUP BY 1, 2, 3, 4, 5
        ORDER BY 1, 2, 3 NULLS FIRST, 4, 5`,
      [restaurantId, from, toExclusive],
    );
    return result.rows.map((row) => ({
      day: row.day,
      tableId: row.table_id,
      dishId: row.dish_id,
      eventName: row.event_name,
      fallbackCategory: row.fallback_category,
      count: row.event_count,
    }));
  }

  async deleteExpired(): Promise<number> {
    const result = await this.pool.query(
      "DELETE FROM public_menu_analytics_events WHERE occurred_at < now() - INTERVAL '90 days'",
    );
    return result.rowCount ?? 0;
  }
}
