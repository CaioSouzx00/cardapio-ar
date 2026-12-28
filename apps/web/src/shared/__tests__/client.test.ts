import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, jsonInit, requestJson } from "../api/client";
import { buildProcessingPollSignature, isActiveJobStatus } from "../../capture";
import { makeProcessingJobDto } from "../../capture/__tests__/test-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shared API client and job status helpers", () => {
  it("maps typed ApiErrorCode responses and status fallbacks without leaking HTML or raw strings", async () => {
    await expect(
      requestJson(
        Promise.resolve(
          new Response(JSON.stringify({ error: "model_not_validated" }), {
            status: 422,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      code: "model_not_validated",
      status: 422,
    });

    await expect(
      requestJson(
        Promise.resolve(
          new Response(JSON.stringify({ error: "unexpected_unknown_code" }), { status: 502 }),
        ),
      ),
    ).rejects.toBeInstanceOf(ApiError);

    await expect(
      requestJson(Promise.resolve(new Response("<html>bad gateway</html>", { status: 503 }))),
    ).rejects.toMatchObject({
      code: "internal_error",
      status: 503,
    });
  });

  it("sends JSON via jsonInit on RPC $put/$patch and preserves credentials override on public calls", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    await requestJson(
      api.admin.tables[":id"].active.$patch(
        { param: { id: "44444444-4444-4444-8444-000000000001" } },
        jsonInit({ active: true }),
      ),
    );
    await api.public.tables[":token"].$get(
      { param: { token: "A".repeat(43) } },
      { init: { credentials: "omit" } },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchSpy.mock.calls[0]!;
    expect(firstInit?.method).toBe("PATCH");
    expect(firstInit?.credentials).toBe("same-origin");
    expect(firstInit?.body).toBe(JSON.stringify({ active: true }));

    const [, secondInit] = fetchSpy.mock.calls[1]!;
    expect(secondInit?.credentials).toBe("omit");
  });

  it("shares active job check and deterministic poll signature across features", () => {
    const queued = makeProcessingJobDto({ status: "queued", currentStage: null });
    const succeeded = makeProcessingJobDto({ status: "succeeded" });

    expect(isActiveJobStatus(queued)).toBe(true);
    expect(isActiveJobStatus(succeeded)).toBe(false);
    expect(isActiveJobStatus(null)).toBe(false);
    expect(buildProcessingPollSignature([{ key: "dish-1", job: queued }])).toContain("dish-1:");
  });
});
