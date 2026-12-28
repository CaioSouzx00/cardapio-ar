import { z } from "zod";

export const viewerFallbackCategories = [
  "unsupported_device",
  "offline",
  "network_error",
  "model_missing",
  "model_corrupt",
  "unsupported_format",
  "permission_denied",
  "out_of_memory",
  "runtime_error",
] as const;

export const viewerFallbackCategorySchema = z.enum(viewerFallbackCategories);
export type ViewerFallbackCategory = z.infer<typeof viewerFallbackCategorySchema>;

export const viewerFallbackEventInputSchema = z
  .object({
    category: viewerFallbackCategorySchema,
  })
  .strict();
export type ViewerFallbackEventInput = z.infer<typeof viewerFallbackEventInputSchema>;
