import type { DishCategory, DishInput } from "@cardapio/contracts";
import { DomainError } from "../../../shared/errors/domain-error.js";

export type Dish = DishInput & {
  id: string;
  restaurantId: string;
  active: boolean;
  publishedModelArtifactId: string | null;
  publishedModelVersion: number | null;
  createdAt: Date;
  updatedAt: Date;
};
export interface DishRepository {
  list(restaurantId: string, activeOnly: boolean, category?: DishCategory): Promise<Dish[]>;
  findById(restaurantId: string, id: string): Promise<Dish | null>;
  create(restaurantId: string, input: DishInput): Promise<Dish>;
  update(restaurantId: string, id: string, input: DishInput): Promise<Dish | null>;
  deactivate(
    restaurantId: string,
    id: string,
  ): Promise<"deactivated" | "already_inactive" | "not_found">;
}
export class DishConflictError extends DomainError {
  declare readonly code: "dish_conflict";

  constructor() {
    super("dish_conflict", "Dish is referenced by historical data");
  }
}

export class DishCoverRequiredError extends DomainError {
  declare readonly code: "cover_image_required";

  constructor() {
    super(
      "cover_image_required",
      "A valid HTTPS cover image is required while a 3D model is published",
    );
  }
}

export function sanitizePublicCoverImageUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      hostname === "localhost" ||
      hostname.endsWith(".local") ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function normalizeDishInput(input: DishInput): DishInput {
  const name = input.name.normalize("NFC").trim();
  const description = input.description.normalize("NFC").trim();
  if (
    !name ||
    name.length > 120 ||
    description.length > 2000 ||
    !Number.isSafeInteger(input.priceCents) ||
    input.priceCents < 0 ||
    input.priceCents > 100_000_000
  ) {
    throw new RangeError("Invalid dish fields");
  }
  return { ...input, name, description, coverImageUrl: input.coverImageUrl?.trim() || null };
}
