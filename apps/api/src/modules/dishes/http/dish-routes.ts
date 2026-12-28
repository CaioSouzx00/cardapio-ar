import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { dishInputSchema, dishListQuerySchema } from "@cardapio/contracts";
import type { DishUseCases } from "../application/dishes.js";
import type { Dish, DishConflictError, DishCoverRequiredError } from "../domain/dish.js";
import type { AppEnvironment } from "../../../shared/http/http-guards.js";
import { parseUuidParam } from "../../../shared/http/parse-params.js";

export const DISH_ERROR_STATUS = {
  dish_conflict: 409,
  cover_image_required: 422,
} as const satisfies Record<
  DishConflictError["code"] | DishCoverRequiredError["code"],
  ContentfulStatusCode
>;

export function toDishDto(dish: Dish) {
  return {
    id: dish.id,
    name: dish.name,
    description: dish.description,
    priceCents: dish.priceCents,
    category: dish.category,
    coverImageUrl: dish.coverImageUrl,
    active: dish.active,
    publishedModelArtifactId: dish.publishedModelArtifactId,
    publishedModelVersion: dish.publishedModelVersion,
    createdAt: dish.createdAt.toISOString(),
    updatedAt: dish.updatedAt.toISOString(),
  };
}

export function createPublicDishRoutes(dishes: DishUseCases, publicRestaurantId: string) {
  return new Hono<AppEnvironment>().get("/dishes", async (c) => {
    const parsed = dishListQuerySchema.safeParse({ category: c.req.query("category") });
    if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
    const result = await dishes.list(publicRestaurantId, true, parsed.data.category);
    return c.json(result.map(toDishDto));
  });
}

export function createDishRoutes(
  dishes: DishUseCases,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  return new Hono<AppEnvironment>()
    .get("/admin/dishes", requireSession, async (c) => {
      const parsed = dishListQuerySchema.safeParse({ category: c.req.query("category") });
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);
      const result = await dishes.list(c.get("session").restaurantId, false, parsed.data.category);
      return c.json(result.map(toDishDto));
    })
    .get("/admin/dishes/:id", requireSession, async (c) => {
      const id = parseUuidParam(c, "id");
      if (!id) return c.json({ error: "invalid_request" }, 400);
      const dish = await dishes.get(c.get("session").restaurantId, id);
      return dish ? c.json(toDishDto(dish)) : c.json({ error: "not_found" }, 404);
    })
    .post("/admin/dishes", requireSession, async (c) => {
      const parsed = dishInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json(
          { error: "invalid_request", fields: parsed.error.flatten().fieldErrors },
          400,
        );
      const dish = await dishes.create(c.get("session").restaurantId, parsed.data);
      return c.json(toDishDto(dish), 201);
    })
    .put("/admin/dishes/:id", requireSession, async (c) => {
      const id = parseUuidParam(c, "id");
      if (!id) return c.json({ error: "invalid_request" }, 400);
      const parsed = dishInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json(
          { error: "invalid_request", fields: parsed.error.flatten().fieldErrors },
          400,
        );
      const dish = await dishes.update(c.get("session").restaurantId, id, parsed.data);
      return dish ? c.json(toDishDto(dish)) : c.json({ error: "not_found" }, 404);
    })
    .delete("/admin/dishes/:id", requireSession, async (c) => {
      const id = parseUuidParam(c, "id");
      if (!id) return c.json({ error: "invalid_request" }, 400);
      const result = await dishes.deactivate(c.get("session").restaurantId, id);
      return result === "not_found" ? c.json({ error: "not_found" }, 404) : c.body(null, 204);
    });
}
