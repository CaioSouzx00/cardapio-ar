import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { CAPTURE_REQUIRED_SLOTS, evaluateCaptureProtocol } from "@cardapio/contracts";
import { createApp } from "../app.js";
import { sanitizeAndInspectCaptureImage } from "../application/image-sanitizer.js";
import { hashPassword } from "../application/password.js";
import { CaptureDomainError } from "../domain/capture.js";
import { LocalPhotoStorage } from "../infrastructure/local-photo-storage.js";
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
  TEST_AUTH_KEY,
  TEST_ORIGIN,
  TEST_PASSWORD,
  uploadSlotRequest,
} from "./helpers/capture-fixtures.js";

let testPasswordHash = "";
let tempStorageDir = "";

function buildCaptureTestApp(options?: { failQueueDispatch?: boolean }) {
  const captureRepository = new InMemoryCaptureRepo();
  const outboxDispatcher = new FakeOutboxDispatcher(captureRepository);
  outboxDispatcher.shouldFail = options?.failQueueDispatch ?? false;

  const app = createApp(
    new InMemoryAuthRepo(testPasswordHash),
    {
      publicAppOrigin: TEST_ORIGIN,
      secureCookies: false,
      authEncryptionKey: TEST_AUTH_KEY,
      trustProxy: false,
    },
    undefined,
    undefined,
    {
      captureRepository,
      photoStorage: new LocalPhotoStorage(tempStorageDir),
      outboxDispatcher,
    },
  );
  return { app, captureRepository, outboxDispatcher };
}

before(async () => {
  testPasswordHash = await hashPassword(TEST_PASSWORD);
  tempStorageDir = await mkdtemp(path.join(os.tmpdir(), "cardapio-capture-test-"));
});

after(async () => {
  if (tempStorageDir) await rm(tempStorageDir, { recursive: true, force: true });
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
});
