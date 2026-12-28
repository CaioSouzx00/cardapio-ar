import type { HttpBindings } from "@hono/node-server";
import type { AuthenticatedSession } from "../../modules/auth/domain/auth.js";

export type AppEnvironment = {
  Bindings: HttpBindings;
  Variables: { session: AuthenticatedSession };
};
