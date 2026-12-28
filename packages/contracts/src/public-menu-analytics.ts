import { z } from "zod";
import { viewerFallbackCategorySchema } from "./viewer-fallback.js";

export const publicMenuAnalyticsEventNames = [
  "menu_opened",
  "dish_viewed",
  "view_3d_clicked",
  "ar_started",
  "ar_unavailable",
  "fallback_shown",
] as const;

export const publicMenuAnalyticsEventInputSchema = z
  .object({
    schemaVersion: z.literal(1),
    eventId: z.string().uuid(),
    eventName: z.enum(publicMenuAnalyticsEventNames),
    dishId: z.string().uuid().optional(),
    fallbackCategory: viewerFallbackCategorySchema.optional(),
  })
  .strict()
  .superRefine((event, context) => {
    const requiresDish =
      event.eventName === "dish_viewed" ||
      event.eventName === "view_3d_clicked" ||
      event.eventName === "ar_started" ||
      event.eventName === "ar_unavailable";
    if (requiresDish && !event.dishId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["dishId"], message: "Required" });
    }
    if (event.eventName === "menu_opened" && event.dishId) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["dishId"], message: "Not allowed" });
    }
    if (event.eventName === "fallback_shown" && !event.fallbackCategory) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fallbackCategory"],
        message: "Required",
      });
    }
    if (event.eventName !== "fallback_shown" && event.fallbackCategory) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fallbackCategory"],
        message: "Not allowed",
      });
    }
  });

export type PublicMenuAnalyticsEventName = (typeof publicMenuAnalyticsEventNames)[number];
export type PublicMenuAnalyticsEventInput = z.infer<typeof publicMenuAnalyticsEventInputSchema>;

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });

export const publicMenuAnalyticsExportQuerySchema = z
  .object({ from: dateSchema, to: dateSchema })
  .strict()
  .superRefine(({ from, to }, context) => {
    const fromMs = Date.parse(`${from}T00:00:00.000Z`);
    const toMs = Date.parse(`${to}T00:00:00.000Z`);
    if (fromMs > toMs || toMs - fromMs > 89 * 24 * 60 * 60 * 1000) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: "Invalid range" });
    }
  });

export type PublicMenuAnalyticsExportQuery = z.infer<typeof publicMenuAnalyticsExportQuerySchema>;
