import { createHash } from "node:crypto";
import {
  CAPTURE_PROTOCOL_RULES,
  isResolutionSufficient,
  orientationFromDimensions,
  type AllowedCaptureMimeType,
  type CaptureOrientation,
} from "@cardapio/contracts";
import { CaptureDomainError } from "../domain/capture.js";
import { stripJpegMetadata } from "./sanitizers/jpeg-sanitizer.js";
import { PNG_SIGNATURE, stripPngMetadata } from "./sanitizers/png-sanitizer.js";
import { stripWebpMetadata } from "./sanitizers/webp-sanitizer.js";

export type SanitizedImage = {
  mimeType: AllowedCaptureMimeType;
  extension: "jpg" | "png" | "webp";
  buffer: Buffer;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  sha256Hex: string;
  locationMetadataStripped: true;
};

type FormatSanitizer = {
  extension: "jpg" | "png" | "webp";
  strip: (raw: Buffer) => { buffer: Buffer; width: number; height: number };
};

const FORMAT_SANITIZERS: Record<AllowedCaptureMimeType, FormatSanitizer> = {
  "image/jpeg": { extension: "jpg", strip: stripJpegMetadata },
  "image/png": { extension: "png", strip: stripPngMetadata },
  "image/webp": { extension: "webp", strip: stripWebpMetadata },
};

function detectMimeType(raw: Buffer): AllowedCaptureMimeType | null {
  if (raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) return "image/jpeg";
  if (raw.length >= 8 && raw.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (
    raw.length >= 12 &&
    raw.subarray(0, 4).toString("ascii") === "RIFF" &&
    raw.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function sanitizeAndInspectCaptureImage(raw: Buffer): SanitizedImage {
  if (raw.length === 0) throw new CaptureDomainError("invalid_image", "Empty image payload");
  if (raw.length > CAPTURE_PROTOCOL_RULES.maxPhotoByteSize) {
    throw new CaptureDomainError("photo_too_large", "Image exceeds maximum allowed byte size");
  }

  const mimeType = detectMimeType(raw);
  if (!mimeType)
    throw new CaptureDomainError("invalid_image", "Unsupported image binary signature");

  const handler = FORMAT_SANITIZERS[mimeType];
  const stripped = handler.strip(raw);
  if (stripped.width > 20_000 || stripped.height > 20_000) {
    throw new CaptureDomainError("invalid_image", "Image dimensions exceed supported bounds");
  }
  if (!isResolutionSufficient(stripped.width, stripped.height)) {
    throw new CaptureDomainError(
      "insufficient_resolution",
      `Image resolution ${stripped.width}x${stripped.height} is below minimum ${CAPTURE_PROTOCOL_RULES.minShortSidePx}x${CAPTURE_PROTOCOL_RULES.minLongSidePx}`,
    );
  }

  return {
    mimeType,
    extension: handler.extension,
    buffer: stripped.buffer,
    byteSize: stripped.buffer.length,
    width: stripped.width,
    height: stripped.height,
    orientation: orientationFromDimensions(stripped.width, stripped.height),
    sha256Hex: createHash("sha256").update(stripped.buffer).digest("hex"),
    locationMetadataStripped: true,
  };
}
