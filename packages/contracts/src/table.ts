import { z } from "zod";

export const tableInputSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

export type TableDto = {
  id: string;
  name: string;
  active: boolean;
  publicUrl: string;
  createdAt: string;
  updatedAt: string;
};
