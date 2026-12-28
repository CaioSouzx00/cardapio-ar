import { Hono } from "hono";
import type { AppEnvironment } from "../../shared/http/app-environment.js";

export type ReadinessChecks = {
  checkDatabase: () => Promise<boolean>;
  checkRedis: (() => Promise<boolean>) | null;
};

export function createHealthRoutes(readiness: ReadinessChecks) {
  return new Hono<AppEnvironment>()
    .get("/health/live", (c) => c.json({ status: "ok" }))
    .get("/health/ready", async (c) => {
      let databaseOk = false;
      try {
        databaseOk = await readiness.checkDatabase();
      } catch {
        databaseOk = false;
      }

      let redisStatus: "ok" | "error" | "not_configured" = "not_configured";
      if (readiness.checkRedis) {
        try {
          redisStatus = (await readiness.checkRedis()) ? "ok" : "error";
        } catch {
          redisStatus = "error";
        }
      }

      const ready = databaseOk && redisStatus !== "error";
      return c.json(
        {
          status: ready ? "ok" : "unavailable",
          checks: {
            database: databaseOk ? "ok" : "error",
            redis: redisStatus,
          },
        },
        ready ? 200 : 503,
      );
    });
}
