import { z } from "zod";
import { CAPTURE_PROTOCOL_VERSION } from "../capture-protocol.js";

export const captureProcessingJobPayloadSchema = z
  .object({
    jobId: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    restaurantId: z.string().uuid(),
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION),
  })
  .strict();

export type CaptureProcessingJobPayload = z.infer<typeof captureProcessingJobPayloadSchema>;
