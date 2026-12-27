import { CaptureDomainError } from "../../domain/capture.js";

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_PRESERVED_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "pHYs",
]);

export function stripPngMetadata(raw: Buffer): { buffer: Buffer; width: number; height: number } {
  if (raw.length < 33 || !raw.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new CaptureDomainError("invalid_image", "Invalid PNG image");
  }

  const chunks: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;

  while (offset + 12 <= raw.length) {
    const length = raw.readUInt32BE(offset);
    const type = raw.subarray(offset + 4, offset + 8).toString("ascii");
    const totalChunkSize = 12 + length;
    if (offset + totalChunkSize > raw.length) {
      throw new CaptureDomainError("invalid_image", "Truncated PNG chunk");
    }

    if (type === "IHDR") {
      if (sawIhdr || length < 13)
        throw new CaptureDomainError("invalid_image", "Invalid PNG IHDR chunk");
      width = raw.readUInt32BE(offset + 8);
      height = raw.readUInt32BE(offset + 12);
      sawIhdr = true;
    } else if (type === "IDAT") {
      sawIdat = true;
    } else if (type === "IEND") {
      sawIend = true;
    }

    if (PNG_PRESERVED_CHUNKS.has(type)) {
      chunks.push(raw.subarray(offset, offset + totalChunkSize));
    }
    offset += totalChunkSize;
    if (type === "IEND") break;
  }

  if (!sawIhdr || !sawIdat || !sawIend || width <= 0 || height <= 0) {
    throw new CaptureDomainError("invalid_image", "PNG image is incomplete or corrupted");
  }
  return { buffer: Buffer.concat(chunks), width, height };
}
