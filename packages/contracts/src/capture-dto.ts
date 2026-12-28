import { z } from "zod";
import {
  captureProcessingJobDtoSchema,
  type CaptureProcessingJobDto,
} from "./capture-job/index.js";
import {
  CAPTURE_PROTOCOL_VERSION,
  captureAngleGroups,
  type AllowedCaptureMimeType,
  type CaptureAngleGroup,
  type CaptureValidationResult,
} from "./capture-protocol.js";

export const captureStatuses = ["draft", "submitted", "archived"] as const;
export type CaptureStatus = (typeof captureStatuses)[number];
export const captureStatusSchema = z.enum(captureStatuses);

export const captureOrientations = ["portrait", "landscape", "square"] as const;
export type CaptureOrientation = (typeof captureOrientations)[number];

export const captureSources = ["live_camera", "image_capture", "file_fallback"] as const;
export type CaptureSource = (typeof captureSources)[number];

export const captureSlotKeySchema = z
  .string()
  .regex(/^(ring_low_(0[1-9]|1[0-9]|20)|ring_high_(0[1-9]|1[0-2])|top_0[1-4])$/);

export function parseCaptureSlotKey(
  slotKey: string,
): { angleGroup: CaptureAngleGroup; slotIndex: number } | null {
  const parsed = captureSlotKeySchema.safeParse(slotKey);
  if (!parsed.success) return null;
  const separator = slotKey.lastIndexOf("_");
  return {
    angleGroup: slotKey.slice(0, separator) as CaptureAngleGroup,
    slotIndex: Number(slotKey.slice(separator + 1)),
  };
}

export const uuidParamSchema = z.string().uuid();

export const createCaptureRequestSchema = z
  .object({
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION).default(CAPTURE_PROTOCOL_VERSION),
  })
  .strict();
export type CreateCaptureRequest = z.infer<typeof createCaptureRequestSchema>;

export const capturePhotoMetadataSchema = z
  .object({
    angleGroup: z.enum(captureAngleGroups),
    slotIndex: z.number().int().min(1).max(20),
    targetAngleDeg: z.number().int().min(0).max(359),
    capturedAt: z.string().datetime(),
    captureSource: z.enum(captureSources),
    clientWidth: z.number().int().min(1).max(20_000),
    clientHeight: z.number().int().min(1).max(20_000),
    orientation: z.enum(captureOrientations),
  })
  .strict();
export type CapturePhotoMetadataInput = z.infer<typeof capturePhotoMetadataSchema>;

export function orientationFromDimensions(width: number, height: number): CaptureOrientation {
  if (width === height) return "square";
  return width > height ? "landscape" : "portrait";
}

export type CapturePhotoDto = {
  id: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  slotIndex: number;
  targetAngleDeg: number;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  locationMetadataStripped: boolean;
  capturedAt: string;
  createdAt: string;
};

export type CaptureSessionDto = {
  id: string;
  dishId: string;
  status: CaptureStatus;
  protocolVersion: typeof CAPTURE_PROTOCOL_VERSION;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  photos: CapturePhotoDto[];
  validation: CaptureValidationResult;
  processingJob: CaptureProcessingJobDto | null;
};

export const dishProcessingStatusDtoSchema = z
  .object({
    dishId: z.string().uuid(),
    latestCaptureId: z.string().uuid().nullable(),
    captureStatus: captureStatusSchema.nullable(),
    photoCount: z.number().int().min(0),
    processingJob: captureProcessingJobDtoSchema.nullable(),
  })
  .strict();

export type DishProcessingStatusDto = z.infer<typeof dishProcessingStatusDtoSchema>;
