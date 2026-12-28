import { randomUUID } from "node:crypto";
import {
  context as otelContext,
  metrics,
  propagation,
  trace,
  SpanStatusCode,
} from "@opentelemetry/api";
import type { MiddlewareHandler } from "hono";
import type { AppEnvironment } from "./app-environment.js";

const meter = metrics.getMeter("@cardapio/api");
const requestDuration = meter.createHistogram("http.server.request.duration", {
  unit: "ms",
  description: "Duration of API requests measured in the server",
});
const requestCount = meter.createCounter("http.server.request.count", {
  description: "Number of API requests by route, method, and status",
});
const ROUTE_FALLBACK = "/unmatched";
const CORRELATION_ID_PATTERN =
  /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

export function createRequestTelemetry(): MiddlewareHandler<AppEnvironment> {
  return async (context, next) => {
    const correlationHeader = context.req.header("x-correlation-id");
    const requestedCorrelationId =
      correlationHeader && CORRELATION_ID_PATTERN.test(correlationHeader)
        ? correlationHeader
        : null;
    const startedAt = performance.now();
    const tracer = trace.getTracer("@cardapio/api");
    const parentContext = propagation.extract(otelContext.active(), {
      traceparent: context.req.header("traceparent") ?? "",
      tracestate: context.req.header("tracestate") ?? "",
    });

    await tracer.startActiveSpan("http.server.request", {}, parentContext, async (span) => {
      const spanContext = span.spanContext();
      const correlationId =
        requestedCorrelationId ??
        (trace.isSpanContextValid(spanContext) ? spanContext.traceId : randomUUID());
      span.setAttribute("http.request.method", context.req.method);
      span.setAttribute("app.correlation_id", correlationId);
      try {
        await next();
      } catch (error) {
        span.recordException(error instanceof Error ? error : new Error("request_failed"));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        const durationMs = Math.max(0, performance.now() - startedAt);
        const route = context.req.routePath || ROUTE_FALLBACK;
        const status = context.res.status;
        const attributes = {
          "http.request.method": context.req.method,
          "http.route": route,
          "http.response.status_code": status,
        };
        span.setAttribute("http.route", route);
        span.setAttribute("http.response.status_code", status);
        if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        requestDuration.record(durationMs, attributes);
        requestCount.add(1, attributes);
        context.header("X-Correlation-ID", correlationId);
        span.end();
      }
    });
  };
}
