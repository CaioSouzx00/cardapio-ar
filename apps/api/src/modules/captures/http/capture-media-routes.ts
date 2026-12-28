import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import type { CaptureReadUseCases } from "../application/capture-read-use-cases.js";
import type { AppEnvironment } from "../../../shared/http/http-guards.js";
import { parseUuidParam } from "../../../shared/http/parse-params.js";

export function createCaptureMediaRoutes(
  readCaptures: CaptureReadUseCases,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  return new Hono<AppEnvironment>()
    .get("/admin/dishes/:id/captures/:captureId/model", requireSession, async (c) => {
      const dishId = parseUuidParam(c, "id");
      const captureId = parseUuidParam(c, "captureId");
      if (!dishId || !captureId) return c.json({ error: "invalid_request" }, 400);

      const found = await readCaptures.readModelArtifactContent(
        c.get("session").restaurantId,
        dishId,
        captureId,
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
    .get("/admin/dishes/:id/captures/:captureId/photos/:photoId", requireSession, async (c) => {
      const dishId = parseUuidParam(c, "id");
      const captureId = parseUuidParam(c, "captureId");
      const photoId = parseUuidParam(c, "photoId");
      if (!dishId || !captureId || !photoId) return c.json({ error: "invalid_request" }, 400);

      const found = await readCaptures.readPhotoContent(
        c.get("session").restaurantId,
        dishId,
        captureId,
        photoId,
      );
      if (!found) return c.json({ error: "not_found" }, 404);
      c.header("Content-Type", found.photo.mimeType);
      c.header("Cache-Control", "private, no-store");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(
        new Uint8Array(found.content.buffer, found.content.byteOffset, found.content.byteLength),
      );
    });
}
