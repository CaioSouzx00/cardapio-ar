import { CaptureDomainError } from "../../domain/capture.js";

const JPEG_SOI = 0xffd8;
const ICC_PROFILE_HEADER = Buffer.from("ICC_PROFILE\0", "ascii");
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function findJpegEoiOffset(raw: Buffer, scanStart: number): number {
  for (let index = scanStart; index < raw.length - 1; index += 1) {
    if (raw[index] === 0xff && raw[index + 1] === 0xd9) return index;
  }
  return -1;
}

export function stripJpegMetadata(raw: Buffer): { buffer: Buffer; width: number; height: number } {
  if (raw.length < 4 || raw.readUInt16BE(0) !== JPEG_SOI) {
    throw new CaptureDomainError("invalid_image", "Invalid JPEG image");
  }

  const chunks: Buffer[] = [raw.subarray(0, 2)];
  let offset = 2;
  let width = 0;
  let height = 0;
  let foundSos = false;

  while (offset < raw.length) {
    if (raw[offset] !== 0xff)
      throw new CaptureDomainError("invalid_image", "Malformed JPEG marker stream");
    while (offset < raw.length && raw[offset] === 0xff) offset += 1;
    if (offset >= raw.length)
      throw new CaptureDomainError("invalid_image", "Truncated JPEG marker");

    const marker = raw[offset]!;
    offset += 1;

    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      chunks.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (marker === 0xd9) {
      chunks.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if (marker === 0xda) {
      if (offset + 2 > raw.length)
        throw new CaptureDomainError("invalid_image", "Truncated JPEG SOS header");
      const sosLength = raw.readUInt16BE(offset);
      if (sosLength < 2 || offset + sosLength > raw.length) {
        throw new CaptureDomainError("invalid_image", "Invalid JPEG SOS length");
      }
      const eoiIndex = findJpegEoiOffset(raw, offset + sosLength);
      if (eoiIndex < 0)
        throw new CaptureDomainError("invalid_image", "Truncated JPEG missing end-of-image marker");
      chunks.push(raw.subarray(offset - 2, eoiIndex + 2));
      foundSos = true;
      break;
    }

    if (offset + 2 > raw.length)
      throw new CaptureDomainError("invalid_image", "Truncated JPEG segment length");
    const segmentLength = raw.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > raw.length) {
      throw new CaptureDomainError("invalid_image", "Invalid JPEG segment bounds");
    }

    const payloadStart = offset + 2;
    const segmentEnd = offset + segmentLength;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7)
        throw new CaptureDomainError("invalid_image", "Invalid JPEG SOF segment");
      height = raw.readUInt16BE(payloadStart + 1);
      width = raw.readUInt16BE(payloadStart + 3);
    }

    const isApp2Icc =
      marker === 0xe2 &&
      segmentLength >= 2 + ICC_PROFILE_HEADER.length &&
      raw
        .subarray(payloadStart, payloadStart + ICC_PROFILE_HEADER.length)
        .equals(ICC_PROFILE_HEADER);
    const shouldStrip =
      marker === 0xe1 ||
      marker === 0xfe ||
      (marker >= 0xe2 && marker <= 0xef && marker !== 0xee && !isApp2Icc);

    if (!shouldStrip) chunks.push(raw.subarray(offset - 2, segmentEnd));
    offset = segmentEnd;
  }

  if (!foundSos || width <= 0 || height <= 0) {
    throw new CaptureDomainError(
      "invalid_image",
      "JPEG image is missing frame dimensions or scan data",
    );
  }
  return { buffer: Buffer.concat(chunks), width, height };
}
