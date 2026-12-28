import { z } from "zod";

export const apiErrorCodes = [
  "unauthorized",
  "session_expired",
  "forbidden_origin",
  "invalid_request",
  "try_again_later",
  "invalid_credentials",
  "not_found",
  "internal_error",
  "dish_conflict",
  "menu_unavailable",
  "dish_not_found",
  "capture_not_found",
  "capture_locked",
  "capture_not_submitted",
  "processing_in_progress",
  "capture_incomplete",
  "invalid_image",
  "insufficient_resolution",
  "photo_too_large",
  "slot_limit_exceeded",
  "slot_mismatch",
  "dish_or_model_not_found",
  "model_not_validated",
  "cover_image_required",
] as const;

export const apiErrorCodeSchema = z.enum(apiErrorCodes);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorResponseSchema = z
  .object({
    error: apiErrorCodeSchema,
  })
  .strict();
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
