import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { rejectModelRequestSchema, uuidParamSchema } from "@cardapio/contracts";
import type { ModelPublicationUseCases } from "../application/model-publication.js";
import type { ModelPublicationDomainError } from "../domain/model-publication.js";
import { toDishModelOverviewDto } from "../../captures/http/capture-mapper.js";
import { parseJsonSafely, type AppEnvironment } from "../../../shared/http/http-guards.js";

export const MODEL_PUBLICATION_ERROR_STATUS = {
  dish_or_model_not_found: 404,
  model_not_validated: 422,
  processing_in_progress: 409,
} as const satisfies Record<ModelPublicationDomainError["code"], ContentfulStatusCode>;

function parseUuid(c: Context<AppEnvironment>, name: string): string | null {
  const parsed = uuidParamSchema.safeParse(c.req.param(name));
  return parsed.success ? parsed.data : null;
}

export function createModelRoutes(
  modelPublication: ModelPublicationUseCases,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  return new Hono<AppEnvironment>()
    .get("/admin/dishes/:id/models", requireSession, async (c) => {
      const dishId = parseUuid(c, "id");
      if (!dishId) return c.json({ error: "invalid_request" }, 400);

      const overview = await modelPublication.getDishModels(c.get("session").restaurantId, dishId);
      return overview
        ? c.json(toDishModelOverviewDto(overview))
        : c.json({ error: "not_found" }, 404);
    })
    .post("/admin/dishes/:id/models/unpublish", requireSession, async (c) => {
      const dishId = parseUuid(c, "id");
      if (!dishId) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const outcome = await modelPublication.unpublishDishModel({
        restaurantId: session.restaurantId,
        dishId,
        actorUserId: session.userId,
      });
      return c.json(toDishModelOverviewDto(outcome.overview));
    })
    .get("/admin/dishes/:id/models/:artifactId", requireSession, async (c) => {
      const dishId = parseUuid(c, "id");
      const artifactId = parseUuid(c, "artifactId");
      if (!dishId || !artifactId) return c.json({ error: "invalid_request" }, 400);

      const found = await modelPublication.readModelArtifactContent(
        c.get("session").restaurantId,
        dishId,
        artifactId,
      );
      if (!found) return c.json({ error: "not_found" }, 404);
      c.header("Content-Type", "model/gltf-binary");
      c.header("Cache-Control", "private, no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header(
        "Content-Disposition",
        `inline; filename="dish-${dishId}-v${found.artifact.artifactVersion}.glb"`,
      );
      c.header("ETag", `"${found.artifact.sha256Hex}"`);
      return c.body(
        new Uint8Array(found.content.buffer, found.content.byteOffset, found.content.byteLength),
      );
    })
    .post("/admin/dishes/:id/models/:artifactId/publish", requireSession, async (c) => {
      const dishId = parseUuid(c, "id");
      const artifactId = parseUuid(c, "artifactId");
      if (!dishId || !artifactId) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const outcome = await modelPublication.publishArtifact({
        restaurantId: session.restaurantId,
        dishId,
        artifactId,
        actorUserId: session.userId,
      });
      return c.json(toDishModelOverviewDto(outcome.overview));
    })
    .post("/admin/dishes/:id/models/:artifactId/reject", requireSession, async (c) => {
      const dishId = parseUuid(c, "id");
      const artifactId = parseUuid(c, "artifactId");
      if (!dishId || !artifactId) return c.json({ error: "invalid_request" }, 400);

      const rawBody = await parseJsonSafely(await c.req.text());
      const parsed = rejectModelRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json(
          { error: "invalid_request", fields: parsed.error.flatten().fieldErrors },
          400,
        );
      }

      const session = c.get("session");
      const outcome = await modelPublication.rejectArtifact({
        restaurantId: session.restaurantId,
        dishId,
        artifactId,
        actorUserId: session.userId,
        reason: parsed.data.reason,
        nextAction: parsed.data.nextAction,
      });
      return c.json(toDishModelOverviewDto(outcome.overview));
    });
}
