import assert from "node:assert/strict";
import type {
  CaptureModelArtifact,
  CaptureOutboxDispatcher,
  CaptureOutboxEvent,
  CaptureProcessingJob,
  CaptureReadRepository,
  CaptureWriteRepository,
  DeletePhotoResult,
  DishCapture,
  DishCapturePhoto,
  DishProcessingStatus,
  ReprocessCaptureResult,
  SubmitCaptureResult,
  UpsertCapturePhotoRecord,
  UpsertPhotoResult,
} from "../../modules/captures/domain/capture.js";
import {
  assertValidCaptureJobTransition,
  CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
  CAPTURE_OUTBOX_EVENT_TYPE,
  CAPTURE_REQUIRED_SLOTS,
  evaluateCaptureProtocol,
} from "@cardapio/contracts";
import type {
  AdminUser,
  AuthRepository,
  AuthenticatedSession,
} from "../../modules/auth/domain/auth.js";
import { createApp } from "../../app.js";
import { encryptTotpSecret, totpCodeAtStep } from "../../modules/auth/application/totp.js";

export const TEST_ORIGIN = "http://localhost:5173";
export const RESTAURANT_A = "11111111-1111-4111-8111-111111111111";
export const RESTAURANT_B = "22222222-2222-4222-8222-222222222222";
export const DISH_A = "33333333-3333-4333-8333-333333333333";
export const DISH_B = "44444444-4444-4444-8444-444444444444";
export const TEST_AUTH_KEY = Buffer.alloc(32, 23);
export const TEST_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const TEST_PASSWORD = "test-only-capture-passphrase-15";

export function makeSyntheticJpeg(
  width: number,
  height: number,
  options?: { withGpsExif?: boolean; omitEoi?: boolean },
): Buffer {
  const segments: Buffer[] = [Buffer.from([0xff, 0xd8])];

  if (options?.withGpsExif) {
    const exifPayload = Buffer.from(
      "Exif\0\0MM\0*\0\0\0\x08GPSLatitude=23.5505S;GPSLongitude=46.6333W",
      "ascii",
    );
    const app1 = Buffer.alloc(4 + exifPayload.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(2 + exifPayload.length, 2);
    exifPayload.copy(app1, 4);
    segments.push(app1);

    const commentPayload = Buffer.from("Device=TestPhone-GPS", "ascii");
    const com = Buffer.alloc(4 + commentPayload.length);
    com[0] = 0xff;
    com[1] = 0xfe;
    com.writeUInt16BE(2 + commentPayload.length, 2);
    commentPayload.copy(com, 4);
    segments.push(com);
  }

  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1;
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  segments.push(
    sof0,
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb]),
  );

  if (!options?.omitEoi) segments.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(segments);
}

export function makeSyntheticPng(width: number, height: number, withExifAndText = true): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(0x12345678, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const parts = [sig, chunk("IHDR", ihdr)];
  if (withExifAndText) {
    parts.push(chunk("eXIf", Buffer.from("GPS_COORDS_SECRET", "ascii")));
    parts.push(chunk("tEXt", Buffer.from("Location\0SecretCafe", "ascii")));
  }
  parts.push(chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

export function makeSyntheticWebp(width: number, height: number, withExif = true): Buffer {
  const riffChunk = (fourCc: string, data: Buffer) => {
    const out = Buffer.alloc(8 + data.length + (data.length % 2));
    out.write(fourCc, 0, "ascii");
    out.writeUInt32LE(data.length, 4);
    data.copy(out, 8);
    return out;
  };
  const vp8x = Buffer.alloc(10);
  vp8x[0] = withExif ? 0x0c : 0x00;
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);

  const vp8 = Buffer.alloc(10);
  vp8[3] = 0x9d;
  vp8[4] = 0x01;
  vp8[5] = 0x2a;
  vp8.writeUInt16LE(width, 6);
  vp8.writeUInt16LE(height, 8);

  const chunks = [riffChunk("VP8X", vp8x), riffChunk("VP8 ", vp8)];
  if (withExif) {
    chunks.push(riffChunk("EXIF", Buffer.from("GPS_LAT_LON", "ascii")));
    chunks.push(riffChunk("XMP ", Buffer.from("<x:xmpmeta>GPS</x:xmpmeta>", "ascii")));
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return Buffer.concat([header, body]);
}

export class InMemoryAuthRepo implements AuthRepository {
  users: AdminUser[];
  sessions = new Map<string, AuthenticatedSession>();
  lastTotpStep = new Map<string, number>();

  constructor(passwordHash: string) {
    const encrypted = encryptTotpSecret(TEST_TOTP_SECRET, TEST_AUTH_KEY);
    const totp = [encrypted.nonce, encrypted.tag, encrypted.ciphertext]
      .map((p) => p.toString("base64url"))
      .join(".");
    this.users = [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        email: "a@example.test",
        passwordHash,
        restaurantId: RESTAURANT_A,
        active: true,
        totpSecretEncrypted: totp,
      },
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
        email: "b@example.test",
        passwordHash,
        restaurantId: RESTAURANT_B,
        active: true,
        totpSecretEncrypted: totp,
      },
    ];
  }

  async findUserByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }
  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    idleExpiresAt: Date;
    totpStep: number;
  }) {
    if (input.totpStep <= (this.lastTotpStep.get(input.userId) ?? -1)) return false;
    this.lastTotpStep.set(input.userId, input.totpStep);
    const user = this.users.find((u) => u.id === input.userId)!;
    this.sessions.set(input.tokenHash, {
      id: `sess-${input.userId}`,
      userId: user.id,
      email: user.email,
      restaurantId: user.restaurantId,
      idleExpiresAt: input.idleExpiresAt,
      expiresAt: input.expiresAt,
    });
    return true;
  }
  async findAndRenewSession(tokenHash: string) {
    return this.sessions.get(tokenHash) ?? null;
  }
  async revokeSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }
}

export class InMemoryCaptureRepo implements CaptureReadRepository, CaptureWriteRepository {
  dishes = new Map<string, string>([
    [DISH_A, RESTAURANT_A],
    [DISH_B, RESTAURANT_B],
  ]);
  captures = new Map<string, DishCapture>();
  jobs = new Map<string, CaptureProcessingJob>();
  artifacts = new Map<string, CaptureModelArtifact[]>();
  outbox = new Map<string, CaptureOutboxEvent & { status: "pending" | "published" }>();
  seq = 1;

  private attachLatestArtifact(job: CaptureProcessingJob | null): CaptureProcessingJob | null {
    if (!job) return null;
    const list = this.artifacts.get(job.captureId) ?? [];
    const latest = list.length > 0 ? list[list.length - 1]! : null;
    return { ...job, modelArtifact: latest };
  }

  async dishExists(restaurantId: string, dishId: string) {
    return this.dishes.get(dishId) === restaurantId;
  }
  async listByDish(restaurantId: string, dishId: string) {
    return [...this.captures.values()]
      .filter((c) => c.restaurantId === restaurantId && c.dishId === dishId)
      .map((c) => ({
        ...c,
        photos: [...c.photos],
        processingJob: this.attachLatestArtifact(this.jobs.get(c.id) ?? null),
      }));
  }
  async listDishProcessingStatuses(restaurantId: string): Promise<DishProcessingStatus[]> {
    const out: DishProcessingStatus[] = [];
    for (const [dishId, owner] of this.dishes.entries()) {
      if (owner !== restaurantId) continue;
      const found = await this.findDishProcessingStatus(restaurantId, dishId);
      if (found) out.push(found);
    }
    return out;
  }
  async findDishProcessingStatus(
    restaurantId: string,
    dishId: string,
  ): Promise<DishProcessingStatus | null> {
    if (this.dishes.get(dishId) !== restaurantId) return null;
    const dishCaptures = [...this.captures.values()]
      .filter((c) => c.restaurantId === restaurantId && c.dishId === dishId)
      .sort((a, b) => {
        const aSubmitted = a.status === "submitted" ? 1 : 0;
        const bSubmitted = b.status === "submitted" ? 1 : 0;
        if (aSubmitted !== bSubmitted) return bSubmitted - aSubmitted;
        const aSubMs = a.submittedAt?.getTime() ?? 0;
        const bSubMs = b.submittedAt?.getTime() ?? 0;
        if (aSubMs !== bSubMs) return bSubMs - aSubMs;
        return b.createdAt.getTime() - a.createdAt.getTime();
      });
    const latest = dishCaptures[0];
    if (!latest) {
      return {
        dishId,
        latestCaptureId: null,
        captureStatus: null,
        photoCount: 0,
        processingJob: null,
      };
    }
    return {
      dishId,
      latestCaptureId: latest.id,
      captureStatus: latest.status,
      photoCount: latest.photos.length,
      processingJob: this.attachLatestArtifact(this.jobs.get(latest.id) ?? null),
    };
  }
  async findById(restaurantId: string, dishId: string, captureId: string) {
    const found = this.captures.get(captureId);
    return found && found.restaurantId === restaurantId && found.dishId === dishId
      ? {
          ...found,
          photos: [...found.photos],
          processingJob: this.attachLatestArtifact(this.jobs.get(found.id) ?? null),
        }
      : null;
  }
  async findProcessingJob(restaurantId: string, dishId: string, captureId: string) {
    const job = this.jobs.get(captureId);
    return job && job.restaurantId === restaurantId && job.dishId === dishId
      ? this.attachLatestArtifact(job)
      : null;
  }
  async findModelArtifact(restaurantId: string, dishId: string, captureId: string) {
    const list = this.artifacts.get(captureId) ?? [];
    const latest = list.length > 0 ? list[list.length - 1]! : null;
    return latest && latest.restaurantId === restaurantId && latest.dishId === dishId
      ? latest
      : null;
  }
  async createOrResumeDraft(restaurantId: string, dishId: string, userId: string) {
    if (this.dishes.get(dishId) !== restaurantId) return null;
    const existing = [...this.captures.values()].find(
      (c) => c.restaurantId === restaurantId && c.dishId === dishId && c.status === "draft",
    );
    if (existing) return { ...existing, photos: [...existing.photos], processingJob: null };
    const now = new Date();
    const created: DishCapture = {
      id: `55555555-5555-4555-8555-${String(this.seq++).padStart(12, "0")}`,
      restaurantId,
      dishId,
      createdByUserId: userId,
      status: "draft",
      protocolVersion: "v1",
      submittedAt: null,
      createdAt: now,
      updatedAt: now,
      photos: [],
      processingJob: null,
    };
    this.captures.set(created.id, created);
    return { ...created, photos: [] };
  }
  async upsertDraftPhoto(input: UpsertCapturePhotoRecord): Promise<UpsertPhotoResult> {
    const capture = this.captures.get(input.captureId);
    if (!capture || capture.restaurantId !== input.restaurantId || capture.dishId !== input.dishId)
      return { kind: "not_found" };
    if (capture.status !== "draft") return { kind: "locked" };
    const idx = capture.photos.findIndex((p) => p.slotKey === input.slotKey);
    if (idx < 0 && capture.photos.length >= 36) return { kind: "limit_exceeded" };
    const replacedStorageKey = idx >= 0 ? capture.photos[idx]!.storageKey : null;
    const now = new Date();
    const photo: DishCapturePhoto = {
      id:
        idx >= 0
          ? capture.photos[idx]!.id
          : `66666666-6666-4666-8666-${String(this.seq++).padStart(12, "0")}`,
      ...input,
      createdAt: idx >= 0 ? capture.photos[idx]!.createdAt : now,
      updatedAt: now,
    };
    if (idx >= 0) capture.photos[idx] = photo;
    else capture.photos.push(photo);
    capture.updatedAt = now;
    return {
      kind: "saved",
      capture: { ...capture, photos: [...capture.photos] },
      replacedStorageKey,
    };
  }
  async deleteDraftPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    slotKey: string,
  ): Promise<DeletePhotoResult> {
    const capture = this.captures.get(captureId);
    if (!capture || capture.restaurantId !== restaurantId || capture.dishId !== dishId)
      return { kind: "not_found" };
    if (capture.status !== "draft") return { kind: "locked" };
    const idx = capture.photos.findIndex((p) => p.slotKey === slotKey);
    if (idx < 0) return { kind: "not_found" };
    const [removed] = capture.photos.splice(idx, 1);
    return {
      kind: "deleted",
      capture: { ...capture, photos: [...capture.photos] },
      deletedStorageKey: removed!.storageKey,
    };
  }
  async submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<SubmitCaptureResult> {
    const capture = this.captures.get(captureId);
    if (!capture || capture.restaurantId !== restaurantId || capture.dishId !== dishId)
      return { kind: "not_found" };
    if (capture.status === "archived") return { kind: "locked" };

    if (capture.status === "submitted") {
      const existingJob = this.jobs.get(capture.id) ?? null;
      const existingOutbox = existingJob ? (this.outbox.get(existingJob.id) ?? null) : null;
      return {
        kind: "submitted",
        capture: {
          ...capture,
          photos: [...capture.photos],
          processingJob: existingJob ? { ...existingJob } : null,
        },
        outboxEvent:
          existingOutbox && existingOutbox.status === "pending"
            ? {
                id: existingOutbox.id,
                restaurantId: existingOutbox.restaurantId,
                aggregateId: existingOutbox.aggregateId,
                eventType: existingOutbox.eventType,
                payload: existingOutbox.payload,
                attempts: existingOutbox.attempts,
                maxAttempts: existingOutbox.maxAttempts,
              }
            : null,
        created: false,
      };
    }

    const validation = evaluateCaptureProtocol(
      capture.photos.map((p) => ({
        slotKey: p.slotKey,
        angleGroup: p.angleGroup,
        width: p.width,
        height: p.height,
      })),
    );
    if (!validation.complete) return { kind: "incomplete", validation };

    const now = new Date();
    capture.status = "submitted";
    capture.submittedAt = now;
    capture.updatedAt = now;

    const job: CaptureProcessingJob = {
      id: `77777777-7777-4777-8777-${String(this.seq++).padStart(12, "0")}`,
      restaurantId,
      dishId,
      captureId: capture.id,
      status: "queued",
      currentStage: null,
      progressPercent: null,
      progressUpdatedAt: null,
      attemptCount: 0,
      maxAttempts: CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
      workerId: null,
      queuedAt: now,
      startedAt: null,
      lastHeartbeatAt: null,
      finishedAt: null,
      durationMs: null,
      failureCode: null,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
      modelArtifact: null,
    };
    this.jobs.set(capture.id, job);

    const outboxEvent: CaptureOutboxEvent & { status: "pending" | "published" } = {
      id: `88888888-8888-4888-8888-${String(this.seq++).padStart(12, "0")}`,
      restaurantId,
      aggregateId: job.id,
      eventType: CAPTURE_OUTBOX_EVENT_TYPE,
      payload: {
        jobId: job.id,
        captureId: capture.id,
        dishId,
        restaurantId,
        protocolVersion: capture.protocolVersion,
      },
      attempts: 0,
      maxAttempts: CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
      status: "pending",
    };
    this.outbox.set(job.id, outboxEvent);

    return {
      kind: "submitted",
      capture: {
        ...capture,
        photos: [...capture.photos],
        processingJob: this.attachLatestArtifact(job),
      },
      outboxEvent,
      created: true,
    };
  }
  async reprocessCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<ReprocessCaptureResult> {
    const capture = this.captures.get(captureId);
    if (!capture || capture.restaurantId !== restaurantId || capture.dishId !== dishId) {
      return { kind: "not_found" };
    }
    if (capture.status !== "submitted") return { kind: "not_submitted" };

    const existingJob = this.jobs.get(captureId);
    if (existingJob && (existingJob.status === "queued" || existingJob.status === "processing")) {
      return { kind: "in_progress" };
    }
    if (existingJob) {
      assertValidCaptureJobTransition(existingJob.status, "queued");
    }

    const now = new Date();
    const job: CaptureProcessingJob = {
      id: existingJob?.id ?? `77777777-7777-4777-8777-${String(this.seq++).padStart(12, "0")}`,
      restaurantId,
      dishId,
      captureId: capture.id,
      status: "queued",
      currentStage: null,
      progressPercent: null,
      progressUpdatedAt: null,
      attemptCount: 0,
      maxAttempts: CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS,
      workerId: null,
      queuedAt: now,
      startedAt: null,
      lastHeartbeatAt: null,
      finishedAt: null,
      durationMs: null,
      failureCode: null,
      failureReason: null,
      createdAt: existingJob?.createdAt ?? now,
      updatedAt: now,
      modelArtifact: null,
    };
    this.jobs.set(capture.id, job);

    const outboxEvent: CaptureOutboxEvent & { status: "pending" | "published" } = {
      id: `88888888-8888-4888-8888-${String(this.seq++).padStart(12, "0")}`,
      restaurantId,
      aggregateId: job.id,
      eventType: CAPTURE_OUTBOX_EVENT_TYPE,
      payload: {
        jobId: job.id,
        captureId: capture.id,
        dishId,
        restaurantId,
        protocolVersion: capture.protocolVersion,
      },
      attempts: 0,
      maxAttempts: CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS,
      status: "pending",
    };
    this.outbox.set(job.id, outboxEvent);

    return {
      kind: "requeued",
      capture: {
        ...capture,
        photos: [...capture.photos],
        processingJob: this.attachLatestArtifact(job),
      },
      outboxEvent,
    };
  }
  async findPhoto(restaurantId: string, dishId: string, captureId: string, photoId: string) {
    const capture = this.captures.get(captureId);
    return capture && capture.restaurantId === restaurantId && capture.dishId === dishId
      ? (capture.photos.find((p) => p.id === photoId) ?? null)
      : null;
  }
}

export class FakeOutboxDispatcher implements CaptureOutboxDispatcher {
  dispatched: CaptureOutboxEvent[] = [];
  shouldFail = false;

  constructor(private readonly repo: InMemoryCaptureRepo) {}

  async dispatchPendingEvent(event: CaptureOutboxEvent): Promise<void> {
    if (this.shouldFail) {
      throw new Error("Redis unavailable");
    }
    this.dispatched.push(event);
    const stored = this.repo.outbox.get(event.aggregateId);
    if (stored) stored.status = "published";
  }
}

export async function loginTestUser(
  app: ReturnType<typeof createApp>,
  email: string,
): Promise<string> {
  const step = Math.floor(Date.now() / 30_000);
  const response = await app.request("/auth/login", {
    method: "POST",
    headers: { Origin: TEST_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: TEST_PASSWORD,
      totpCode: totpCodeAtStep(TEST_TOTP_SECRET, step),
    }),
  });
  assert.equal(response.status, 200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0]!;
}

export function uploadSlotRequest(
  app: ReturnType<typeof createApp>,
  cookie: string,
  dishId: string,
  captureId: string,
  slot: (typeof CAPTURE_REQUIRED_SLOTS)[number],
  bytes: Buffer,
  captureSource: "live_camera" | "image_capture" = "live_camera",
) {
  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array(bytes)], `${slot.slotKey}.jpg`, { type: "image/jpeg" }),
  );
  form.append(
    "metadata",
    JSON.stringify({
      angleGroup: slot.angleGroup,
      slotIndex: slot.slotIndex,
      targetAngleDeg: slot.targetAngleDeg,
      capturedAt: new Date().toISOString(),
      captureSource,
      clientWidth: 1280,
      clientHeight: 720,
      orientation: "landscape",
    }),
  );
  return app.request(`/admin/dishes/${dishId}/captures/${captureId}/photos/${slot.slotKey}`, {
    method: "PUT",
    headers: { Origin: TEST_ORIGIN, Cookie: cookie },
    body: form,
  });
}
