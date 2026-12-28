import {
  publicMenuAnalyticsEventInputSchema,
  publicMenuResponseSchema,
  type PublicMenuAnalyticsEventInput,
  type PublicMenuAnalyticsEventName,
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

export function createPublicMenuAnalyticsEvent(
  eventName: PublicMenuAnalyticsEventName,
  options?: { dishId?: string; fallbackCategory?: ViewerFallbackCategory },
): PublicMenuAnalyticsEventInput {
  return publicMenuAnalyticsEventInputSchema.parse({
    schemaVersion: 1,
    eventId: crypto.randomUUID(),
    eventName,
    ...options,
  });
}

export async function reportPublicMenuEvent(
  token: string,
  event: PublicMenuAnalyticsEventInput,
): Promise<void> {
  const encoded = jsonInit(publicMenuAnalyticsEventInputSchema.parse(event));
  await requestVoid(
    api.public.tables[":token"].events.$post(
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

export function reportViewerFallback(
  token: string,
  category: ViewerFallbackCategory,
  dishId?: string,
): PublicMenuAnalyticsEventInput {
  return createPublicMenuAnalyticsEvent("fallback_shown", {
    fallbackCategory: category,
    ...(dishId ? { dishId } : {}),
  });
}
