import { CaptureDomainError } from "../../domain/capture.js";

export function stripWebpMetadata(raw: Buffer): { buffer: Buffer; width: number; height: number } {
  if (
    raw.length < 20 ||
    raw.subarray(0, 4).toString("ascii") !== "RIFF" ||
    raw.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new CaptureDomainError("invalid_image", "Invalid WebP image");
  }

  const riffDeclaredEnd = Math.min(raw.length, 8 + raw.readUInt32LE(4));
  const payloadChunks: Buffer[] = [];
  let offset = 12;
  let width = 0;
  let height = 0;

  while (offset + 8 <= riffDeclaredEnd) {
    const fourCc = raw.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = raw.readUInt32LE(offset + 4);
    const totalChunkLength = 8 + chunkSize + (chunkSize % 2);
    if (offset + 8 + chunkSize > riffDeclaredEnd || offset + totalChunkLength > raw.length) {
      throw new CaptureDomainError("invalid_image", "Truncated WebP chunk");
    }

    const dataOffset = offset + 8;
    if (fourCc === "VP8 " && chunkSize >= 10) {
      if (
        raw[dataOffset + 3] !== 0x9d ||
        raw[dataOffset + 4] !== 0x01 ||
        raw[dataOffset + 5] !== 0x2a
      ) {
        throw new CaptureDomainError("invalid_image", "Invalid WebP VP8 bitstream");
      }
      width = raw.readUInt16LE(dataOffset + 6) & 0x3fff;
      height = raw.readUInt16LE(dataOffset + 8) & 0x3fff;
    } else if (fourCc === "VP8L" && chunkSize >= 5) {
      if (raw[dataOffset] !== 0x2f)
        throw new CaptureDomainError("invalid_image", "Invalid WebP VP8L bitstream");
      const bits = raw.readUInt32LE(dataOffset + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (fourCc === "VP8X" && chunkSize >= 10) {
      width = (raw.readUIntLE(dataOffset + 4, 3) & 0xffffff) + 1;
      height = (raw.readUIntLE(dataOffset + 7, 3) & 0xffffff) + 1;
    }

    if (fourCc !== "EXIF" && fourCc !== "XMP ") {
      const slice = raw.subarray(offset, offset + totalChunkLength);
      if (fourCc === "VP8X" && chunkSize >= 1) {
        const chunkCopy = Buffer.from(slice);
        chunkCopy[8] = chunkCopy[8]! & ~0x0c;
        payloadChunks.push(chunkCopy);
      } else {
        payloadChunks.push(slice);
      }
    }
    offset += totalChunkLength;
  }

  if (width <= 0 || height <= 0 || payloadChunks.length === 0) {
    throw new CaptureDomainError("invalid_image", "WebP image is missing dimensions or image data");
  }

  const body = Buffer.concat(payloadChunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return { buffer: Buffer.concat([header, body]), width, height };
}
