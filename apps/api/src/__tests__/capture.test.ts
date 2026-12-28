import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  canTransitionCaptureJobStatus,
  assertValidCaptureJobTransition,
  CAPTURE_REQUIRED_SLOTS,
  evaluateCaptureProtocol,
} from "@cardapio/contracts";
import { createApp } from "../app.js";
import { sanitizeAndInspectCaptureImage } from "../modules/captures/application/image-sanitizer.js";
import { hashPassword } from "../modules/auth/application/password.js";
import {
  CaptureDomainError,
  type CaptureModelArtifact,
} from "../modules/captures/domain/capture.js";
import type { DishRepository } from "../modules/dishes/domain/dish.js";
import type { ModelPublicationRepository } from "../modules/models/domain/model-publication.js";
import type { TableRepository } from "../modules/tables/domain/table.js";
import { LocalModelStorage } from "../modules/captures/infrastructure/local-model-storage.js";
import { LocalPhotoStorage } from "../modules/captures/infrastructure/local-photo-storage.js";
import { PublicMenuCache } from "../shared/cache/public-menu-cache.js";
import { noopLogger } from "../shared/logging/logger.js";
import {
  DISH_A,
  DISH_B,
  FakeOutboxDispatcher,
  InMemoryAuthRepo,
  InMemoryCaptureRepo,
  loginTestUser,
  makeSyntheticJpeg,
  makeSyntheticPng,
  makeSyntheticWebp,
  RESTAURANT_A,
  TEST_AUTH_KEY,
  TEST_ORIGIN,
  TEST_PASSWORD,
  uploadSlotRequest,
} from "./helpers/capture-fixtures.js";

let testPasswordHash = "";
let tempStorageDir = "";
let tempModelDir = "";

function buildCaptureTestApp(options?: { failQueueDispatch?: boolean }) {
  const captureRepository = new InMemoryCaptureRepo();
  const outboxDispatcher = new FakeOutboxDispatcher(captureRepository);
  outboxDispatcher.shouldFail = options?.failQueueDispatch ?? false;

  const dishRepository: DishRepository = {
    list: async () => [],
    findById: async () => null,
    create: async () => {
      throw new Error("unused");
    },
    update: async () => null,
    deactivate: async () => "not_found",
  };
  const tableRepository: TableRepository = {
    list: async () => [],
    create: async () => {
      throw new Error("unused");
    },
    setActive: async () => null,
    rotateToken: async () => null,
    resolve: async () => null,
    resolveModel: async () => null,
  };
  const modelPublicationRepository: ModelPublicationRepository = {
    getDishModelOverview: async () => null,
    findArtifactById: async () => null,
    publishArtifact: async () => ({ kind: "not_found" }),
    unpublishDishModel: async () => ({ kind: "not_found" }),
    rejectArtifact: async () => ({ kind: "not_found" }),
  };

  const app = createApp({
    config: {
      publicAppOrigin: TEST_ORIGIN,
      publicRestaurantId: RESTAURANT_A,
      secureCookies: false,
      authEncryptionKey: TEST_AUTH_KEY,
      trustProxy: false,
    },
    repositories: {
      auth: new InMemoryAuthRepo(testPasswordHash),
      dishes: dishRepository,
      tables: tableRepository,
      captureRead: captureRepository,
      captureWrite: captureRepository,
      modelPublication: modelPublicationRepository,
      publicMenuAnalytics: {
        record: async () => true,
        aggregate: async () => [],
        deleteExpired: async () => 0,
      },
    },
    storage: {
      photos: new LocalPhotoStorage(tempStorageDir),
      models: new LocalModelStorage(tempModelDir),
    },
    publicMenuCache: new PublicMenuCache(),
    outboxDispatcher,
    readiness: {
      checkDatabase: async () => true,
      checkRedis: null,
    },
    logger: noopLogger,
  });
  return { app, captureRepository, outboxDispatcher };
}

before(async () => {
  testPasswordHash = await hashPassword(TEST_PASSWORD);
  tempStorageDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-capture-test-"));
  tempModelDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-model-test-"));
});

after(async () => {
  if (tempStorageDir) await rm(tempStorageDir, { recursive: true, force: true });
  if (tempModelDir) await rm(tempModelDir, { recursive: true, force: true });
});

describe("capture protocol and image sanitizer", () => {
  it("evaluates completeness across all required angle rings and orientation-independent resolution", () => {
    const fullSet = CAPTURE_REQUIRED_SLOTS.map((slot) => ({
      slotKey: slot.slotKey,
      angleGroup: slot.angleGroup,
      width: 720,
      height: 1280,
    }));
    assert.equal(evaluateCaptureProtocol(fullSet).complete, true);

    const incomplete = evaluateCaptureProtocol(fullSet.slice(0, 19));
    assert.equal(incomplete.complete, false);
    assert.deepEqual(incomplete.missingRequiredSlots, ["top_02"]);

    const lowRes = evaluateCaptureProtocol([
      { ...fullSet[0]!, width: 719, height: 1280 },
      ...fullSet.slice(1),
    ]);
    assert.equal(lowRes.complete, false);
    assert.deepEqual(lowRes.invalidResolutionSlots, ["ring_low_01"]);
  });

  it("strips EXIF/GPS metadata from JPEG, PNG, and WebP while verifying real dimensions", () => {
    const jpeg = sanitizeAndInspectCaptureImage(
      makeSyntheticJpeg(1280, 720, { withGpsExif: true }),
    );
    assert.equal(jpeg.mimeType, "image/jpeg");
    assert.equal(jpeg.orientation, "landscape");
    assert.equal(jpeg.buffer.includes(Buffer.from("GPSLatitude")), false);
    assert.equal(jpeg.buffer.includes(Buffer.from("Device=TestPhone-GPS")), false);
    assert.equal(jpeg.buffer.includes(Buffer.from([0xff, 0xe1])), false);

    const png = sanitizeAndInspectCaptureImage(makeSyntheticPng(1080, 1920, true));
    assert.equal(png.mimeType, "image/png");
    assert.equal(png.orientation, "portrait");
    assert.equal(png.buffer.includes(Buffer.from("GPS_COORDS_SECRET")), false);
    assert.equal(png.buffer.includes(Buffer.from("SecretCafe")), false);

    const webp = sanitizeAndInspectCaptureImage(makeSyntheticWebp(1440, 1080, true));
    assert.equal(webp.mimeType, "image/webp");
    assert.equal(webp.width, 1440);
    assert.equal(webp.buffer.includes(Buffer.from("GPS_LAT_LON")), false);
    assert.equal(webp.buffer.includes(Buffer.from("xmpmeta")), false);
  });

  it("rejects spoofed non-images, truncated JPEGs, and undersized images", () => {
    assert.throws(
      () => sanitizeAndInspectCaptureImage(Buffer.from("%PDF-1.4 fake jpg")),
      (error: unknown) => error instanceof CaptureDomainError && error.code === "invalid_image",
    );
    assert.throws(
      () => sanitizeAndInspectCaptureImage(makeSyntheticJpeg(1280, 720, { omitEoi: true })),
      (error: unknown) => error instanceof CaptureDomainError && error.code === "invalid_image",
    );
    assert.throws(
      () => sanitizeAndInspectCaptureImage(makeSyntheticJpeg(640, 480)),
      (error: unknown) =>
        error instanceof CaptureDomainError && error.code === "insufficient_resolution",
    );
  });
});

describe("capture API endpoints, authorization, and authoritative submission gating", () => {
  it("enforces authentication, CSRF origin, and tenant isolation across restaurants", async () => {
    const { app } = buildCaptureTestApp();

    const unauth = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN },
    });
    assert.equal(unauth.status, 401);

    const cookieA = await loginTestUser(app, "a@example.test");
    const crossOrigin = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: "https://evil.example", Cookie: cookieA },
    });
    assert.equal(crossOrigin.status, 403);

    const crossTenant = await app.request(`/admin/dishes/${DISH_B}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(crossTenant.status, 404);
  });

  it("blocks incomplete submission, strips GPS on upload, supports delete/retake, and locks after submit", async () => {
    const { app } = buildCaptureTestApp();
    const cookieA = await loginTestUser(app, "a@example.test");

    const createRes = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ protocolVersion: "v1" }),
    });
    assert.equal(createRes.status, 201);
    const draft = (await createRes.json()) as { id: string };

    const invalidRes = await uploadSlotRequest(
      app,
      cookieA,
      DISH_A,
      draft.id,
      CAPTURE_REQUIRED_SLOTS[0]!,
      Buffer.from("not-an-image"),
    );
    assert.equal(invalidRes.status, 400);

    const jpegBytes = makeSyntheticJpeg(1280, 720, { withGpsExif: true });
    for (const slot of CAPTURE_REQUIRED_SLOTS.slice(0, 19)) {
      const putRes = await uploadSlotRequest(app, cookieA, DISH_A, draft.id, slot, jpegBytes);
      assert.equal(putRes.status, 200);
    }

    const blockedRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(blockedRes.status, 422);
    const blockedBody = (await blockedRes.json()) as {
      error: string;
      validation: { missingRequiredSlots: string[] };
    };
    assert.equal(blockedBody.error, "capture_incomplete");
    assert.deepEqual(blockedBody.validation.missingRequiredSlots, ["top_02"]);

    const delRes = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/photos/ring_low_01`,
      { method: "DELETE", headers: { Origin: TEST_ORIGIN, Cookie: cookieA } },
    );
    assert.equal(delRes.status, 200);

    for (const slot of [CAPTURE_REQUIRED_SLOTS[0]!, CAPTURE_REQUIRED_SLOTS[19]!]) {
      const uploadRes = await uploadSlotRequest(
        app,
        cookieA,
        DISH_A,
        draft.id,
        slot,
        jpegBytes,
        "image_capture",
      );
      assert.equal(uploadRes.status, 200);
    }

    const submitRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(submitRes.status, 200);
    const submitted = (await submitRes.json()) as {
      status: string;
      photos: Array<{ id: string; locationMetadataStripped: boolean }>;
    };
    assert.equal(submitted.status, "submitted");
    assert.equal(submitted.photos.length, 20);
    assert.equal(
      submitted.photos.every((p) => p.locationMetadataStripped),
      true,
    );

    const photoReadRes = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/photos/${submitted.photos[0]!.id}`,
      { headers: { Cookie: cookieA } },
    );
    assert.equal(photoReadRes.status, 200);
    assert.equal(photoReadRes.headers.get("x-content-type-options"), "nosniff");
    const servedBytes = Buffer.from(await photoReadRes.arrayBuffer());
    assert.equal(servedBytes.includes(Buffer.from("GPSLatitude")), false);

    const lockedDelete = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/photos/ring_low_01`,
      { method: "DELETE", headers: { Origin: TEST_ORIGIN, Cookie: cookieA } },
    );
    assert.equal(lockedDelete.status, 409);
  });

  it("creates an idempotent processing job on submit, handles repeated submit, and degrades gracefully if Redis is unavailable", async () => {
    const { app, captureRepository, outboxDispatcher } = buildCaptureTestApp({
      failQueueDispatch: true,
    });
    const cookieA = await loginTestUser(app, "a@example.test");
    const cookieB = await loginTestUser(app, "b@example.test");

    const createRes = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ protocolVersion: "v1" }),
    });
    const draft = (await createRes.json()) as { id: string };
    const jpegBytes = makeSyntheticJpeg(1280, 720);
    for (const slot of CAPTURE_REQUIRED_SLOTS) {
      const putRes = await uploadSlotRequest(app, cookieA, DISH_A, draft.id, slot, jpegBytes);
      assert.equal(putRes.status, 200);
    }

    // Even when Redis enqueue fails, submit returns quickly and keeps outbox event pending for worker relay.
    const firstSubmit = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(firstSubmit.status, 200);
    const firstBody = (await firstSubmit.json()) as {
      status: string;
      processingJob: { id: string; status: string; attemptCount: number } | null;
    };
    assert.equal(firstBody.status, "submitted");
    assert.ok(firstBody.processingJob);
    assert.equal(firstBody.processingJob.status, "queued");
    assert.equal(firstBody.processingJob.attemptCount, 0);
    assert.equal(captureRepository.jobs.size, 1);
    assert.equal(captureRepository.outbox.get(firstBody.processingJob.id)?.status, "pending");

    // Once Redis recovers, repeating submit is idempotent: no duplicate job is created and pending outbox dispatches.
    outboxDispatcher.shouldFail = false;
    const secondSubmit = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(secondSubmit.status, 200);
    const secondBody = (await secondSubmit.json()) as {
      processingJob: { id: string; status: string } | null;
    };
    assert.equal(secondBody.processingJob?.id, firstBody.processingJob.id);
    assert.equal(captureRepository.jobs.size, 1);
    assert.equal(outboxDispatcher.dispatched.length, 1);
    assert.equal(captureRepository.outbox.get(firstBody.processingJob.id)?.status, "published");

    // Repeating submit a third time neither creates a job nor re-dispatches already-published outbox.
    const thirdSubmit = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(thirdSubmit.status, 200);
    assert.equal(captureRepository.jobs.size, 1);
    assert.equal(outboxDispatcher.dispatched.length, 1);

    // Status endpoint returns job cleanly for owner restaurant and blocks anonymous/cross-tenant access.
    const jobRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/job`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(jobRes.status, 200);
    const jobDto = (await jobRes.json()) as {
      id: string;
      status: string;
      durationMs: number | null;
    };
    assert.equal(jobDto.id, firstBody.processingJob.id);
    assert.equal(jobDto.status, "queued");
    assert.equal(jobDto.durationMs, null);

    const unauthJob = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/job`);
    assert.equal(unauthJob.status, 401);

    const crossTenantJob = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/job`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(crossTenantJob.status, 404);
  });

  it("streams validated GLB artifacts only to authorized restaurant admins and supports safe reprocessing", async () => {
    const { app, captureRepository, outboxDispatcher } = buildCaptureTestApp();
    const cookieA = await loginTestUser(app, "a@example.test");
    const cookieB = await loginTestUser(app, "b@example.test");

    const createRes = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ protocolVersion: "v1" }),
    });
    const draft = (await createRes.json()) as { id: string };

    // Reprocess is rejected while still in draft
    const draftReprocess = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/reprocess`,
      { method: "POST", headers: { Origin: TEST_ORIGIN, Cookie: cookieA } },
    );
    assert.equal(draftReprocess.status, 409);

    const jpegBytes = makeSyntheticJpeg(1280, 720);
    for (const slot of CAPTURE_REQUIRED_SLOTS) {
      const putRes = await uploadSlotRequest(app, cookieA, DISH_A, draft.id, slot, jpegBytes);
      assert.equal(putRes.status, 200);
    }

    const submitRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(submitRes.status, 200);

    // Reprocess while job is queued/processing returns 409
    const busyReprocess = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/reprocess`,
      { method: "POST", headers: { Origin: TEST_ORIGIN, Cookie: cookieA } },
    );
    assert.equal(busyReprocess.status, 409);

    // Model download returns 404 before a validated artifact exists
    const missingModel = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/model`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(missingModel.status, 404);

    // Failed validation artifact must never be served
    const failedKey = "99999999-9999-4999-8999-000000000001.glb";
    const fakeGlb = Buffer.from("glTF\x02\x00\x00\x00\x0c\x00\x00\x00");
    await writeFile(path.join(tempModelDir, failedKey), fakeGlb);
    const job = captureRepository.jobs.get(draft.id)!;
    const baseArtifact: CaptureModelArtifact = {
      id: "99999999-9999-4999-8999-000000000001",
      restaurantId: job.restaurantId,
      dishId: DISH_A,
      captureId: draft.id,
      jobId: job.id,
      artifactVersion: 1,
      format: "glb",
      storageKey: failedKey,
      sha256Hex: createHash("sha256").update(fakeGlb).digest("hex"),
      byteSize: fakeGlb.byteLength,
      triangleCount: 1_200,
      vertexCount: 700,
      textureCount: 1,
      pipelineVersion: "1.0.0",
      engine: "colmap_openmvs",
      engineVersion: "colmap-3.11",
      toolVersions: { trimesh: "5.2.6" },
      pipelineConfig: {
        engine: "colmap_openmvs",
        targetMaxBytes: 10 * 1024 * 1024,
        hardMaxBytes: 12 * 1024 * 1024,
        targetTriangles: 35_000,
        maxTextureSizePx: 1024,
        enableKtx2: true,
        enableMeshopt: true,
        timeoutSeconds: 300,
        maxMemoryMb: 2048,
        maxCpuThreads: 4,
      },
      dimensions: {
        widthMeters: 0.28,
        heightMeters: 0.09,
        depthMeters: 0.28,
        min: [-0.14, 0, -0.14],
        max: [0.14, 0.09, 0.14],
        centeredBaseAtOrigin: true,
      },
      compression: {
        ktx2Applied: false,
        ktx2Requested: true,
        ktx2Reason: "ktx_cli_unavailable_fallback_png",
        meshoptApplied: true,
        meshoptRequested: true,
        meshoptReason: "meshopt_validated_with_decoder",
      },
      qualityMetrics: {
        byteSize: fakeGlb.byteLength,
        targetMaxBytes: 10 * 1024 * 1024,
        hardMaxBytes: 12 * 1024 * 1024,
        withinTargetBudget: true,
        qualityToleranceUsed: false,
        qualityProofSummary: null,
        triangleCount: 1_200,
        originalTriangleCount: 4_000,
        vertexCount: 700,
        meshCount: 1,
        materialCount: 1,
        textureCount: 1,
        textureMaxResolutionPx: 1024,
        hasUvs: true,
        hasTextures: true,
        componentCountBeforeCleanup: 2,
        componentCountAfterCleanup: 1,
      },
      validationStatus: "failed",
      validationReport: {
        valid: false,
        validatorName: "gltf-validator",
        validatorVersion: "2.0.0",
        errorCount: 1,
        warningCount: 0,
        checks: {
          glbHeaderValid: true,
          jsonChunkValid: false,
          viewerOpenable: false,
          coherentScale: true,
          coherentOrientation: true,
          visibleTexture: false,
          withinSizeBudget: true,
        },
        issues: ["Invalid GLB"],
      },
      eligibleForPublish: false,
      publishedAt: null,
      reviewStatus: "not_eligible",
      isCurrentlyPublished: false,
      reviewedAt: null,
      reviewedByEmail: null,
      rejectionReason: null,
      requestedNextAction: null,
      createdAt: new Date(),
    };
    captureRepository.artifacts.set(draft.id, [baseArtifact]);

    const failedModelRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/model`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(failedModelRes.status, 404);

    // Passed artifact streams cleanly to owner and blocks unauth / cross-tenant
    const passedKey = "99999999-9999-4999-8999-000000000002.glb";
    await writeFile(path.join(tempModelDir, passedKey), fakeGlb);
    captureRepository.artifacts.set(draft.id, [
      baseArtifact,
      {
        ...baseArtifact,
        id: "99999999-9999-4999-8999-000000000002",
        artifactVersion: 2,
        storageKey: passedKey,
        validationStatus: "passed",
        eligibleForPublish: true,
        reviewStatus: "pending_review",
      },
    ]);

    const unauthModel = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/model`);
    assert.equal(unauthModel.status, 401);

    const crossTenantModel = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/model`,
      { headers: { Cookie: cookieB } },
    );
    assert.equal(crossTenantModel.status, 404);

    const okModel = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/model`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(okModel.status, 200);
    assert.equal(okModel.headers.get("content-type"), "model/gltf-binary");
    assert.equal(okModel.headers.get("x-content-type-options"), "nosniff");
    assert.equal(okModel.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await okModel.arrayBuffer()), fakeGlb);

    // Once job finishes, reprocessing requires valid origin and re-arms outbox
    job.status = "succeeded";
    job.finishedAt = new Date();
    const badOriginReprocess = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/reprocess`,
      { method: "POST", headers: { Origin: "https://evil.example", Cookie: cookieA } },
    );
    assert.equal(badOriginReprocess.status, 403);

    const reprocessOk = await app.request(
      `/admin/dishes/${DISH_A}/captures/${draft.id}/reprocess`,
      { method: "POST", headers: { Origin: TEST_ORIGIN, Cookie: cookieA } },
    );
    assert.equal(reprocessOk.status, 200);
    const reprocessedBody = (await reprocessOk.json()) as {
      processingJob: { status: string; modelArtifact: { artifactVersion: number } | null } | null;
    };
    assert.equal(reprocessedBody.processingJob?.status, "queued");
    assert.equal(reprocessedBody.processingJob?.modelArtifact?.artifactVersion, 2);
    assert.equal(outboxDispatcher.dispatched.length, 2);
  });

  it("validates job state transitions, exposes authorized dish processing status endpoints, and strips internal paths/stacks", async () => {
    assert.equal(canTransitionCaptureJobStatus("queued", "processing"), true);
    assert.equal(canTransitionCaptureJobStatus("queued", "failed"), true);
    assert.equal(canTransitionCaptureJobStatus("queued", "succeeded"), false);
    assert.equal(canTransitionCaptureJobStatus("processing", "succeeded"), true);
    assert.equal(canTransitionCaptureJobStatus("processing", "failed"), true);
    assert.equal(canTransitionCaptureJobStatus("processing", "queued"), true);
    assert.equal(canTransitionCaptureJobStatus("processing", "processing"), false);
    assert.equal(
      canTransitionCaptureJobStatus("processing", "processing", { allowStaleReclaim: true }),
      true,
    );
    assert.equal(canTransitionCaptureJobStatus("succeeded", "failed"), false);
    assert.equal(canTransitionCaptureJobStatus("failed", "processing"), false);
    assert.throws(() => assertValidCaptureJobTransition("queued", "succeeded"));

    const { app, captureRepository } = buildCaptureTestApp();
    const cookieA = await loginTestUser(app, "a@example.test");
    const cookieB = await loginTestUser(app, "b@example.test");

    const unauthList = await app.request("/admin/dishes/processing-status");
    assert.equal(unauthList.status, 401);

    const invalidDishStatus = await app.request("/admin/dishes/not-a-uuid/processing-status", {
      headers: { Cookie: cookieA },
    });
    assert.equal(invalidDishStatus.status, 400);

    const crossTenantDishStatus = await app.request(`/admin/dishes/${DISH_B}/processing-status`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(crossTenantDishStatus.status, 404);

    // Create and submit a full capture for DISH_A
    const createRes = await app.request(`/admin/dishes/${DISH_A}/captures`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA, "Content-Type": "application/json" },
      body: JSON.stringify({ protocolVersion: "v1" }),
    });
    const draft = (await createRes.json()) as { id: string };
    const jpegBytes = makeSyntheticJpeg(1280, 720);
    for (const slot of CAPTURE_REQUIRED_SLOTS) {
      const putRes = await uploadSlotRequest(app, cookieA, DISH_A, draft.id, slot, jpegBytes);
      assert.equal(putRes.status, 200);
    }
    const submitRes = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/submit`, {
      method: "POST",
      headers: { Origin: TEST_ORIGIN, Cookie: cookieA },
    });
    assert.equal(submitRes.status, 200);

    // Simulate processing with real stage and null progress (engine does not report %)
    const job = captureRepository.jobs.get(draft.id)!;
    job.status = "processing";
    job.workerId = "internal-worker-secret-host-99";
    job.startedAt = new Date("2026-12-26T10:00:00.000Z");
    job.currentStage = "photogrammetry";
    job.progressPercent = null;
    job.progressUpdatedAt = new Date("2026-12-26T10:00:05.000Z");

    const dishStatusRes = await app.request(`/admin/dishes/${DISH_A}/processing-status`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(dishStatusRes.status, 200);
    const dishStatusBody = (await dishStatusRes.json()) as {
      dishId: string;
      latestCaptureId: string;
      processingJob: Record<string, unknown>;
    };
    assert.equal(dishStatusBody.dishId, DISH_A);
    assert.equal(dishStatusBody.latestCaptureId, draft.id);
    assert.equal(dishStatusBody.processingJob.status, "processing");
    assert.equal(dishStatusBody.processingJob.currentStage, "photogrammetry");
    assert.equal(dishStatusBody.processingJob.currentStageLabel, "Reconstrução 3D (fotogrametria)");
    assert.equal(dishStatusBody.processingJob.progressPercent, null);
    assert.equal("workerId" in dishStatusBody.processingJob, false);

    // Simulate failed job containing sensitive internal path/stack/connection string in DB
    job.status = "failed";
    job.currentStage = null;
    job.progressPercent = null;
    job.finishedAt = new Date("2026-12-26T10:01:00.000Z");
    job.durationMs = 60_000;
    job.failureCode = "unexpected_unmapped_code";
    job.failureReason =
      "Error: ENOENT C:\\secret\\key.pem at Worker.run (/app/src/worker.ts:42:5) redis://user:pass@127.0.0.1:6379";

    const listRes = await app.request("/admin/dishes/processing-status", {
      headers: { Cookie: cookieA },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as Array<{
      dishId: string;
      processingJob: {
        status: string;
        failureReason: string | null;
        nextAction: string;
        nextStepMessage: string | null;
      } | null;
    }>;
    assert.equal(listBody.length, 1);
    assert.equal(listBody[0]!.dishId, DISH_A);
    const failedJob = listBody[0]!.processingJob!;
    assert.equal(failedJob.status, "failed");
    assert.equal(failedJob.failureReason?.includes("C:\\secret"), false);
    assert.equal(failedJob.failureReason?.includes("/app/src"), false);
    assert.equal(failedJob.failureReason?.includes("redis://"), false);
    assert.equal(failedJob.nextAction, "retry_processing");
    assert.ok(failedJob.nextStepMessage);

    // Tenant B still cannot read DISH_A job
    const crossTenantJob = await app.request(`/admin/dishes/${DISH_A}/captures/${draft.id}/job`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(crossTenantJob.status, 404);
  });
});
