import type { Context } from "hono";
import { uuidParamSchema } from "@cardapio/contracts";
import type { AppEnvironment } from "./app-environment.js";

export function parseUuidParam(c: Context<AppEnvironment>, name = "id"): string | null {
  const parsed = uuidParamSchema.safeParse(c.req.param(name));
  return parsed.success ? parsed.data : null;
}
