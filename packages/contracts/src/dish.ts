import { z } from "zod";
import { publicDishModelDtoSchema } from "./model-artifact.js";

export const dishCategories = [
  "entrada",
  "prato_principal",
  "sobremesa",
  "bebida",
  "acompanhamento",
  "outro",
] as const;

export const dishInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000),
    priceCents: z.number().int().min(0).max(100_000_000),
    category: z.enum(dishCategories),
    coverImageUrl: z.string().trim().max(2048).url().nullable(),
  })
  .strict();

export const dishListQuerySchema = z
  .object({ category: z.enum(dishCategories).optional() })
  .strict();

export type DishInput = z.infer<typeof dishInputSchema>;
export type DishCategory = (typeof dishCategories)[number];

export const dishDtoSchema = dishInputSchema
  .extend({
    id: z.string().uuid(),
    active: z.boolean(),
    publishedModelArtifactId: z.string().uuid().nullable(),
    publishedModelVersion: z.number().int().min(1).nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
export type DishDto = z.infer<typeof dishDtoSchema>;

export const publicDishDtoSchema = dishInputSchema
  .pick({
    name: true,
    description: true,
    priceCents: true,
    category: true,
    coverImageUrl: true,
  })
  .extend({
    id: z.string().uuid(),
    publishedModel: publicDishModelDtoSchema.nullable(),
  })
  .strict();
export type PublicDishDto = z.infer<typeof publicDishDtoSchema>;
