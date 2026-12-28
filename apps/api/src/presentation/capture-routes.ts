import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import {
  CAPTURE_PROTOCOL_RULES,
  capturePhotoMetadataSchema,
  captureSlotKeySchema,
  createCaptureRequestSchema,
  uuidParamSchema,
  type CapturePhotoMetadataInput,
} from "@cardapio/contracts";
import type { CaptureUseCases } from "../application/captures.js";
import { CaptureDomainError } from "../domain/capture.js";
import {
  toCaptureProcessingJobDto,
  toCaptureSessionDto,
  toDishProcessingStatusDto,
} from "./capture-mapper.js";
import { parseJsonSafely, type AppEnvironment } from "./http-guards.js";

function parseUuid(c: Context<AppEnvironment>, name: string): string | null {
  const parsed = uuidParamSchema.safeParse(c.req.param(name));
  return parsed.success ? parsed.data : null;
}

function parseSlot(c: Context<AppEnvironment>): string | null {
  const parsed = captureSlotKeySchema.safeParse(c.req.param("slotKey"));
  return parsed.success ? parsed.data : null;
}

async function parseMultipartUpload(
  c: Context<AppEnvironment>,
): Promise<
  | { errorStatus: 400 | 413; errorCode: string }
  | { file: File; metadata: CapturePhotoMetadataInput }
> {
  const body = await c.req.parseBody().catch(() => null);
  if (!body) return { errorStatus: 400, errorCode: "invalid_request" };

  const uploadedFile = body["file"];
  const metadataRaw = body["metadata"];
  if (!(uploadedFile instanceof File) || typeof metadataRaw !== "string") {
    return { errorStatus: 400, errorCode: "invalid_request" };
  }
  if (uploadedFile.size > CAPTURE_PROTOCOL_RULES.maxPhotoByteSize) {
    return { errorStatus: 413, errorCode: "photo_too_large" };
  }

  const metadataJson = await parseJsonSafely(metadataRaw);
  const metadataParsed = capturePhotoMetadataSchema.safeParse(metadataJson);
  if (!metadataParsed.success) {
    return { errorStatus: 400, errorCode: "invalid_request" };
  }
  return { file: uploadedFile, metadata: metadataParsed.data };
}

export function createCaptureRoutes(
  captures: CaptureUseCases | null,
  requireSession: MiddlewareHandler<AppEnvironment>,
) {
  return new Hono<AppEnvironment>()
    .get("/admin/dishes/processing-status", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const list = await captures.listDishProcessingStatuses(c.get("session").restaurantId);
      return c.json(list.map(toDishProcessingStatusDto));
    })
    .get("/admin/dishes/:id/processing-status", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      if (!dishId) return c.json({ error: "invalid_request" }, 400);
      const session = c.get("session");
      const status = await captures.getDishProcessingStatus(session.restaurantId, dishId);
      if (!status) return c.json({ error: "dish_not_found" }, 404);
      if (status.processingJob) {
        console.info(
          JSON.stringify({
            event: "capture.dish_status_queried",
            restaurantId: session.restaurantId,
            dishId,
            captureId: status.latestCaptureId,
            jobId: status.processingJob.id,
            status: status.processingJob.status,
          }),
        );
      }
      return c.json(toDishProcessingStatusDto(status));
    })
    .get("/admin/dishes/:id/captures", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      if (!dishId) return c.json({ error: "invalid_request" }, 400);
      const list = await captures.listByDish(c.get("session").restaurantId, dishId);
      return list
        ? c.json(list.map(toCaptureSessionDto))
        : c.json({ error: "dish_not_found" }, 404);
    })
    .post("/admin/dishes/:id/captures", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      if (!dishId) return c.json({ error: "invalid_request" }, 400);
      const rawText = await c.req.text();
      const rawBody: unknown = rawText.trim() === "" ? {} : await parseJsonSafely(rawText);
      const parsed = createCaptureRequestSchema.safeParse(rawBody);
      if (!parsed.success) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const capture = await captures.createOrResumeDraft(
        session.restaurantId,
        dishId,
        session.userId,
      );
      console.info(
        JSON.stringify({
          event: "capture.draft_ready",
          restaurantId: session.restaurantId,
          dishId,
          captureId: capture.id,
          photoCount: capture.photos.length,
        }),
      );
      return c.json(toCaptureSessionDto(capture), 201);
    })
    .put(
      "/admin/dishes/:id/captures/:captureId/photos/:slotKey",
      requireSession,
      bodyLimit({
        maxSize: CAPTURE_PROTOCOL_RULES.maxPhotoByteSize + 256 * 1024,
        onError: (c) => c.json({ error: "photo_too_large" }, 413),
      }),
      async (c) => {
        if (!captures) return c.json({ error: "not_found" }, 404);
        const dishId = parseUuid(c, "id");
        const captureId = parseUuid(c, "captureId");
        const slotKey = parseSlot(c);
        if (!dishId || !captureId || !slotKey) return c.json({ error: "invalid_request" }, 400);

        const upload = await parseMultipartUpload(c);
        if ("errorStatus" in upload) return c.json({ error: upload.errorCode }, upload.errorStatus);

        const session = c.get("session");
        try {
          const updated = await captures.saveDraftPhoto({
            restaurantId: session.restaurantId,
            dishId,
            captureId,
            slotKey,
            metadata: upload.metadata,
            imageBuffer: Buffer.from(await upload.file.arrayBuffer()),
          });
          console.info(
            JSON.stringify({
              event: "capture.photo_saved",
              restaurantId: session.restaurantId,
              dishId,
              captureId,
              slotKey,
              totalPhotos: updated.photos.length,
            }),
          );
          return c.json(toCaptureSessionDto(updated));
        } catch (error) {
          if (error instanceof CaptureDomainError) {
            console.info(
              JSON.stringify({
                event: "capture.photo_rejected",
                restaurantId: session.restaurantId,
                dishId,
                captureId,
                slotKey,
                reason: error.code,
              }),
            );
          }
          throw error;
        }
      },
    )
    .delete("/admin/dishes/:id/captures/:captureId/photos/:slotKey", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      const slotKey = parseSlot(c);
      if (!dishId || !captureId || !slotKey) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const updated = await captures.deleteDraftPhoto(
        session.restaurantId,
        dishId,
        captureId,
        slotKey,
      );
      console.info(
        JSON.stringify({
          event: "capture.photo_deleted",
          restaurantId: session.restaurantId,
          dishId,
          captureId,
          slotKey,
        }),
      );
      return c.json(toCaptureSessionDto(updated));
    })
    .post("/admin/dishes/:id/captures/:captureId/submit", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      if (!dishId || !captureId) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      try {
        const submitted = await captures.submitCapture(session.restaurantId, dishId, captureId);
        console.info(
          JSON.stringify({
            event: "capture.submitted",
            restaurantId: session.restaurantId,
            dishId,
            captureId,
            totalPhotos: submitted.photos.length,
            jobId: submitted.processingJob?.id ?? null,
            jobStatus: submitted.processingJob?.status ?? null,
          }),
        );
        return c.json(toCaptureSessionDto(submitted));
      } catch (error) {
        if (error instanceof CaptureDomainError && error.code === "capture_incomplete") {
          console.info(
            JSON.stringify({
              event: "capture.submit_blocked",
              restaurantId: session.restaurantId,
              dishId,
              captureId,
              totalCaptured: error.validation?.totalCaptured ?? 0,
              missingCount: error.validation?.missingRequiredSlots.length ?? 0,
            }),
          );
        }
        throw error;
      }
    })
    .get("/admin/dishes/:id/captures/:captureId/job", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      if (!dishId || !captureId) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const job = await captures.getProcessingJob(session.restaurantId, dishId, captureId);
      if (!job) return c.json({ error: "not_found" }, 404);
      console.info(
        JSON.stringify({
          event: "capture.job_status_queried",
          restaurantId: session.restaurantId,
          dishId,
          captureId,
          jobId: job.id,
          status: job.status,
        }),
      );
      return c.json(toCaptureProcessingJobDto(job));
    })
    .post("/admin/dishes/:id/captures/:captureId/reprocess", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      if (!dishId || !captureId) return c.json({ error: "invalid_request" }, 400);

      const session = c.get("session");
      const requeued = await captures.reprocessCapture(session.restaurantId, dishId, captureId);
      console.info(
        JSON.stringify({
          event: "capture.reprocess_requested",
          restaurantId: session.restaurantId,
          dishId,
          captureId,
          jobId: requeued.processingJob?.id ?? null,
          status: requeued.processingJob?.status ?? null,
        }),
      );
      return c.json(toCaptureSessionDto(requeued));
    })
    .get("/admin/dishes/:id/captures/:captureId/model", requireSession, async (c) => {
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      if (!dishId || !captureId) return c.json({ error: "invalid_request" }, 400);

      const found = await captures.readModelArtifactContent(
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
      if (!captures) return c.json({ error: "not_found" }, 404);
      const dishId = parseUuid(c, "id");
      const captureId = parseUuid(c, "captureId");
      const photoId = parseUuid(c, "photoId");
      if (!dishId || !captureId || !photoId) return c.json({ error: "invalid_request" }, 400);

      const found = await captures.readPhotoContent(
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
