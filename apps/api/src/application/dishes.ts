import type { DishCategory, DishInput } from "@cardapio/contracts";
import type { DishRepository } from "../domain/dish.js";
import { normalizeDishInput } from "../domain/dish.js";

export class DishUseCases {
  constructor(private readonly repository: DishRepository) {}
  list(restaurantId: string, activeOnly: boolean, category?: DishCategory) {
    return this.repository.list(restaurantId, activeOnly, category);
  }
  get(restaurantId: string, id: string) {
    return this.repository.findById(restaurantId, id);
  }
  create(restaurantId: string, input: DishInput) {
    return this.repository.create(restaurantId, normalizeDishInput(input));
  }
  update(restaurantId: string, id: string, input: DishInput) {
    return this.repository.update(restaurantId, id, normalizeDishInput(input));
  }
  deactivate(restaurantId: string, id: string) {
    return this.repository.deactivate(restaurantId, id);
  }
}
