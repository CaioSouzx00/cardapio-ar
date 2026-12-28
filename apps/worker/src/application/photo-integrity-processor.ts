import { createHash } from "node:crypto";
import { evaluateCaptureProtocol } from "@cardapio/contracts";
import {
  PermanentProcessingError,
  TransientProcessingError,
  type CapturePhotoInput,
  type CapturePhotoReader,
  type CaptureProcessor,
  type CaptureProgressUpdate,
  type ClaimedCaptureJob,
} from "../domain/capture-job.js";

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new TransientProcessingError(
      "processing_aborted",
      "Processing aborted before completion",
    );
  }
}

async function waitWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0) return;
  assertNotAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new TransientProcessingError("processing_aborted", "Processing aborted during wait"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class CaptureValidationProcessor implements CaptureProcessor {
  constructor(
    private readonly photoReader: CapturePhotoReader,
    private readonly simulatedStageMs = 0,
  ) {}

  async process(input: {
    job: ClaimedCaptureJob;
    photos: readonly CapturePhotoInput[];
    signal: AbortSignal;
    reportProgress?: (update: CaptureProgressUpdate) => Promise<void>;
  }): Promise<void> {
    assertNotAborted(input.signal);

    const validation = evaluateCaptureProtocol(
      input.photos.map((photo) => ({
        slotKey: photo.slotKey,
        angleGroup: photo.angleGroup,
        width: photo.width,
        height: photo.height,
      })),
    );
    if (!validation.complete) {
      throw new PermanentProcessingError(
        "capture_incomplete",
        "Capture photo set does not satisfy protocol v1 requirements",
      );
    }

    const totalPhotos = input.photos.length;
    await input.reportProgress?.({
      stage: "photo_validation",
      progressPercent: totalPhotos > 0 ? 0 : null,
    });

    for (const [index, photo] of input.photos.entries()) {
      assertNotAborted(input.signal);
      const bytes = await this.photoReader.read(photo.storageKey);
      if (!bytes) {
        throw new PermanentProcessingError(
          "missing_capture_photo",
          `Sanitized capture photo missing for slot ${photo.slotKey}`,
        );
      }
      if (bytes.byteLength !== photo.byteSize) {
        throw new PermanentProcessingError(
          "photo_size_mismatch",
          `Photo size mismatch for slot ${photo.slotKey}`,
        );
      }
      const actualSha256 = createHash("sha256").update(bytes).digest("hex");
      if (actualSha256 !== photo.sha256Hex) {
        throw new PermanentProcessingError(
          "photo_checksum_mismatch",
          `Photo checksum mismatch for slot ${photo.slotKey}`,
        );
      }

      const verifiedCount = index + 1;
      if (
        totalPhotos > 0 &&
        (verifiedCount === totalPhotos ||
          verifiedCount % Math.max(1, Math.floor(totalPhotos / 4)) === 0)
      ) {
        await input.reportProgress?.({
          stage: "photo_validation",
          progressPercent: Math.round((verifiedCount / totalPhotos) * 100),
        });
      }
    }

    await waitWithAbort(this.simulatedStageMs, input.signal);
  }
}
