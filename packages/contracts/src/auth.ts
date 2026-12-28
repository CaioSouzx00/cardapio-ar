import { z } from "zod";

export const restaurantSchema = z.object({
  name: z.string().trim().min(1),
});

export type Restaurant = z.infer<typeof restaurantSchema>;

export const loginRequestSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(1024),
    totpCode: z.string().regex(/^\d{6}$/),
  })
  .strict();

export type LoginRequest = z.infer<typeof loginRequestSchema>;
