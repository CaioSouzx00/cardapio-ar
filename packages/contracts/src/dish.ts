import { z } from "zod";
import type { PublicDishModelDto } from "./model-artifact.js";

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

export type DishDto = DishInput & {
  id: string;
  active: boolean;
  publishedModelArtifactId: string | null;
  publishedModelVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export type PublicDishDto = Pick<
  DishInput,
  "name" | "description" | "priceCents" | "category" | "coverImageUrl"
> & { id: string; publishedModel: PublicDishModelDto | null };
