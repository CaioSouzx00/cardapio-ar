import {
  publicMenuResponseSchema,
  viewerFallbackEventInputSchema,
  type PublicMenuResponse,
  type ViewerFallbackCategory,
} from "@cardapio/contracts";
import { api, jsonInit, requestJson, requestVoid } from "../shared/api/client";
import { currentTraceHeaders, publicMenuSpan, recordApiTtfb } from "../shared/telemetry";

export async function fetchPublicMenu(
  token: string,
  signal: AbortSignal,
): Promise<PublicMenuResponse> {
  return publicMenuSpan("public.menu.fetch", async (span) => {
    const startedAt = performance.now();
    const resourceEntryCount = performance.getEntriesByType("resource").length;
    const payload = await requestJson<unknown>(
      api.public.tables[":token"].$get(
        { param: { token } },
        {
          init: {
            signal,
            credentials: "omit",
            headers: {
              ...currentTraceHeaders(),
              "x-correlation-id": span.spanContext().traceId,
            },
          },
        },
      ),
    );
    const result = publicMenuResponseSchema.parse(payload);
    span.setAttribute("app.correlation_id", span.spanContext().traceId);
    span.setAttribute("http.request.method", "GET");
    span.setAttribute("http.route", "/public/tables/:token");
    span.setAttribute("http.response.status_code", 200);
    span.setAttribute("network.request.duration_ms", performance.now() - startedAt);
    const resource = performance
      .getEntriesByType("resource")
      .slice(resourceEntryCount)
      .reverse()
      .find(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming && entry.initiatorType === "fetch",
      );
    if (resource instanceof PerformanceResourceTiming) {
      const ttfbMs = Math.max(0, resource.responseStart - resource.startTime);
      span.setAttribute("network.ttfb_ms", ttfbMs);
      recordApiTtfb(ttfbMs);
    }
    return result;
  });
}

export async function reportPublicViewerFallback(
  token: string,
  category: ViewerFallbackCategory,
): Promise<void> {
  const body = viewerFallbackEventInputSchema.parse({ category });
  const encoded = jsonInit(body);
  await requestVoid(
    api.public.tables[":token"]["viewer-fallback"].$post(
      { param: { token } },
      {
        init: {
          ...encoded.init,
          credentials: "omit",
          keepalive: true,
        },
      },
    ),
  );
}
