import { context, trace, SpanStatusCode, type Span } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, WebTracerProvider } from "@opentelemetry/sdk-trace-web";
import { onLCP, onTTFB } from "web-vitals";

const endpoint =
  typeof window === "undefined" ? "http://localhost:4318" : `${window.location.origin}/otlp`;
const resource = resourceFromAttributes({ "service.name": "cardapio-web" });
const tracerProvider = new WebTracerProvider({
  resource,
  spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }))],
});
tracerProvider.register();

const meterProvider = new MeterProvider({
  resource,
  readers: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` }),
      exportIntervalMillis: 10_000,
    }),
  ],
});
const meter = meterProvider.getMeter("cardapio-public-menu");
const webVital = meter.createHistogram("public.menu.web_vital", { unit: "ms" });
const apiTtfb = meter.createHistogram("public.menu.api.ttfb", { unit: "ms" });
const mediaDownload = meter.createHistogram("public.menu.media.download.duration", { unit: "ms" });
const mediaSize = meter.createHistogram("public.menu.media.download.bytes", { unit: "By" });
const firstImageReady = meter.createHistogram("public.menu.first_image.ready", { unit: "ms" });
const viewerReady = meter.createHistogram("public.menu.viewer.ready", { unit: "ms" });
const photoZoomReady = meter.createHistogram("public.menu.photo_zoom.ready", { unit: "ms" });
const tracer = trace.getTracer("cardapio-public-menu");
let firstImageRecorded = false;

onTTFB((metric) => webVital.record(metric.value, { vital: "ttfb" }));
onLCP((metric) => webVital.record(metric.value, { vital: "lcp" }));

export function publicMenuSpan<T>(name: string, operation: (span: Span) => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, async (span) => {
    try {
      const result = await operation(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.recordException(error instanceof Error ? error : new Error("operation_failed"));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function currentTraceHeaders(): Record<string, string> {
  const spanContext = trace.getSpan(context.active())?.spanContext();
  if (!spanContext) return {};
  const flags = spanContext.traceFlags.toString(16).padStart(2, "0");
  return { traceparent: `00-${spanContext.traceId}-${spanContext.spanId}-${flags}` };
}

export function recordMediaResource(url: string, mediaType: "image" | "glb"): void {
  const entry = performance.getEntriesByName(url, "resource").at(-1);
  if (!(entry instanceof PerformanceResourceTiming)) return;
  const durationMs = Math.max(0, entry.responseEnd - entry.startTime);
  mediaDownload.record(durationMs, { "media.type": mediaType });
  if (mediaType === "image" && !firstImageRecorded) {
    firstImageRecorded = true;
    firstImageReady.record(Math.max(0, entry.responseEnd));
  }
  const downloadedBytes = entry.transferSize || entry.encodedBodySize;
  if (downloadedBytes > 0) mediaSize.record(downloadedBytes, { "media.type": mediaType });
}

export function recordApiTtfb(durationMs: number): void {
  apiTtfb.record(Math.max(0, durationMs));
}

export function recordViewerReady(durationMs: number): void {
  viewerReady.record(Math.max(0, durationMs));
}

export function recordPhotoZoomReady(durationMs: number): void {
  photoZoomReady.record(Math.max(0, durationMs));
}
