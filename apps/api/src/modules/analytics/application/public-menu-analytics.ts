import type {
  PublicMenuAnalyticsEventInput,
  PublicMenuAnalyticsExportQuery,
} from "@cardapio/contracts";
import type {
  PublicMenuAnalyticsContext,
  PublicMenuAnalyticsRepository,
} from "../domain/public-menu-analytics.js";

export class PublicMenuAnalyticsUseCases {
  constructor(private readonly repository: PublicMenuAnalyticsRepository) {}

  record(
    context: PublicMenuAnalyticsContext,
    event: PublicMenuAnalyticsEventInput,
  ): Promise<boolean> {
    if (event.dishId && !context.dishIds.includes(event.dishId)) {
      return Promise.resolve(false);
    }
    return this.repository.record(context, event);
  }

  exportCsv(restaurantId: string, query: PublicMenuAnalyticsExportQuery): Promise<string> {
    const from = new Date(`${query.from}T00:00:00.000Z`);
    const toExclusive = new Date(Date.parse(`${query.to}T00:00:00.000Z`) + 24 * 60 * 60 * 1000);
    return this.repository.aggregate(restaurantId, from, toExclusive).then((rows) => {
      const lines = ["day,table_id,dish_id,event_name,fallback_category,count"];
      for (const row of rows) {
        lines.push(
          [
            row.day,
            row.tableId,
            row.dishId ?? "",
            row.eventName,
            row.fallbackCategory ?? "",
            String(row.count),
          ].join(","),
        );
      }
      return `${lines.join("\r\n")}\r\n`;
    });
  }
}
