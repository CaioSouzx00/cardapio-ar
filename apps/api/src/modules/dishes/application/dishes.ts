import type { DishCategory, DishInput } from "@cardapio/contracts";
import {
  DishCoverRequiredError,
  normalizeDishInput,
  sanitizePublicCoverImageUrl,
  type DishRepository,
} from "../domain/dish.js";
import type { MenuCacheInvalidator } from "../../../shared/cache/menu-cache.js";

export class DishUseCases {
  constructor(
    private readonly repository: DishRepository,
    private readonly menuCacheInvalidator: MenuCacheInvalidator,
  ) {}

  list(restaurantId: string, activeOnly: boolean, category?: DishCategory) {
    return this.repository.list(restaurantId, activeOnly, category);
  }

  get(restaurantId: string, id: string) {
    return this.repository.findById(restaurantId, id);
  }

  async create(restaurantId: string, input: DishInput) {
    const created = await this.repository.create(restaurantId, normalizeDishInput(input));
    await this.menuCacheInvalidator.invalidateRestaurantMenu(restaurantId);
    return created;
  }

  async update(restaurantId: string, id: string, input: DishInput) {
    const normalized = normalizeDishInput(input);
    const existing = await this.repository.findById(restaurantId, id);
    if (!existing) return null;
    if (
      existing.publishedModelArtifactId !== null &&
      sanitizePublicCoverImageUrl(normalized.coverImageUrl) === null
    ) {
      throw new DishCoverRequiredError();
    }
    const updated = await this.repository.update(restaurantId, id, normalized);
    if (updated) {
      await this.menuCacheInvalidator.invalidateRestaurantMenu(restaurantId);
    }
    return updated;
  }

  async deactivate(restaurantId: string, id: string) {
    const outcome = await this.repository.deactivate(restaurantId, id);
    if (outcome === "deactivated") {
      await this.menuCacheInvalidator.invalidateRestaurantMenu(restaurantId);
    }
    return outcome;
  }
}
