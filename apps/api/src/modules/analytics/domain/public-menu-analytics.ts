import type { PublicMenuAnalyticsEventInput, ViewerFallbackCategory } from "@cardapio/contracts";

export type PublicMenuAnalyticsContext = {
  tableId: string;
  restaurantId: string;
  dishIds: readonly string[];
};

export type PublicMenuAnalyticsRow = {
  day: string;
  tableId: string;
  dishId: string | null;
  eventName: PublicMenuAnalyticsEventInput["eventName"];
  fallbackCategory: ViewerFallbackCategory | null;
  count: number;
};

export interface PublicMenuAnalyticsRepository {
  record(
    context: PublicMenuAnalyticsContext,
    event: PublicMenuAnalyticsEventInput,
  ): Promise<boolean>;
  aggregate(restaurantId: string, from: Date, toExclusive: Date): Promise<PublicMenuAnalyticsRow[]>;
  deleteExpired(): Promise<number>;
}

export type PublicMenuAnalyticsContextResolver = (
  token: string,
) => Promise<PublicMenuAnalyticsContext | null>;
