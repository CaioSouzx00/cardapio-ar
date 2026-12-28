import { z } from "zod";
import { publicDishDtoSchema } from "./dish.js";

export const tableInputSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

export const tableActiveInputSchema = z.object({ active: z.boolean() }).strict();
export type TableActiveInput = z.infer<typeof tableActiveInputSchema>;

export const tableDtoSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(80),
    active: z.boolean(),
    publicUrl: z.string().min(1).max(2048),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type TableDto = z.infer<typeof tableDtoSchema>;

export const publicMenuResponseSchema = z
  .object({
    restaurantName: z.string().min(1).max(160),
    tableName: z.string().max(80),
    dishes: z.array(publicDishDtoSchema),
  })
  .strict();
export type PublicMenuResponse = z.infer<typeof publicMenuResponseSchema>;
