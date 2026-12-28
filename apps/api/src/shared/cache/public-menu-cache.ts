import type { MenuCacheInvalidator } from "../../modules/models/domain/model-publication.js";
import type { PublicMenuResolution } from "../../modules/tables/domain/table.js";

export class PublicMenuCache implements MenuCacheInvalidator {
  private readonly byToken = new Map<string, PublicMenuResolution>();
  private readonly tokensByRestaurant = new Map<string, Set<string>>();

  constructor(private readonly maxEntries = 500) {}

  get(token: string): PublicMenuResolution | null {
    const entry = this.byToken.get(token);
    if (!entry) return null;
    this.byToken.delete(token);
    this.byToken.set(token, entry);
    return entry;
  }

  set(token: string, resolution: PublicMenuResolution): void {
    if (this.byToken.has(token)) {
      this.byToken.delete(token);
    } else if (this.byToken.size >= this.maxEntries) {
      const oldestToken = this.byToken.keys().next().value;
      if (oldestToken) {
        this.deleteToken(oldestToken);
      }
    }
    this.byToken.set(token, resolution);
    if (resolution.restaurantId) {
      let bucket = this.tokensByRestaurant.get(resolution.restaurantId);
      if (!bucket) {
        bucket = new Set<string>();
        this.tokensByRestaurant.set(resolution.restaurantId, bucket);
      }
      bucket.add(token);
    }
  }

  async invalidateRestaurantMenu(restaurantId: string): Promise<void> {
    const bucket = this.tokensByRestaurant.get(restaurantId);
    if (!bucket) return;
    for (const token of bucket) {
      this.byToken.delete(token);
    }
    this.tokensByRestaurant.delete(restaurantId);
  }

  clear(): void {
    this.byToken.clear();
    this.tokensByRestaurant.clear();
  }

  private deleteToken(token: string): void {
    const existing = this.byToken.get(token);
    this.byToken.delete(token);
    if (!existing?.restaurantId) return;
    const bucket = this.tokensByRestaurant.get(existing.restaurantId);
    if (!bucket) return;
    bucket.delete(token);
    if (bucket.size === 0) {
      this.tokensByRestaurant.delete(existing.restaurantId);
    }
  }
}
