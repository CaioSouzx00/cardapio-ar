import React, { Suspense } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicDishDto } from "@cardapio/contracts";
import {
  classifyViewerException,
  inspectGlbPayload,
  type ViewerFailureInfo,
} from "../../shared/components/model-viewer-failure";
import { ViewerErrorBoundary } from "../../shared/components/ViewerErrorBoundary";
import { PublicMenuView } from "../PublicMenuView";

const TOKEN = "A".repeat(43);

const SAFARI_IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const CHROME_ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const originalUserAgent = navigator.userAgent;
const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
const originalWebglDescriptor = Object.getOwnPropertyDescriptor(window, "WebGLRenderingContext");
const originalGetContextDescriptor = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext",
);

function setNavigatorEnvironment(options: {
  userAgent?: string;
  onLine?: boolean;
  webglSupported?: boolean;
}): void {
  if (options.userAgent !== undefined) {
    Object.defineProperty(window.navigator, "userAgent", {
      value: options.userAgent,
      configurable: true,
    });
  }
  if (options.onLine !== undefined) {
    Object.defineProperty(window.navigator, "onLine", {
      value: options.onLine,
      configurable: true,
    });
  }
  if (options.webglSupported) {
    Object.defineProperty(window, "WebGLRenderingContext", {
      value: function FakeWebGLRenderingContext() {},
      configurable: true,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      value: (contextId: string) => {
        if (contextId === "webgl2" || contextId === "webgl") {
          return {
            getExtension: () => ({ loseContext: () => undefined }),
          };
        }
        return null;
      },
      configurable: true,
    });
  } else {
    Object.defineProperty(window, "WebGLRenderingContext", {
      value: undefined,
      configurable: true,
    });
  }
}

function buildGlbBytes(
  jsonObject: Record<string, unknown>,
  options?: { version?: number; truncateBytes?: number },
): Uint8Array {
  const rawJson = new TextEncoder().encode(JSON.stringify(jsonObject));
  const paddedLength = Math.ceil(rawJson.byteLength / 4) * 4;
  const paddedJson = new Uint8Array(paddedLength);
  paddedJson.fill(0x20);
  paddedJson.set(rawJson, 0);

  const totalLength = 20 + paddedLength;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, options?.version ?? 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, paddedLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buffer, 20, paddedLength).set(paddedJson);

  const full = new Uint8Array(buffer);
  if (options?.truncateBytes && options.truncateBytes > 0) {
    return full.slice(0, Math.max(0, full.byteLength - options.truncateBytes));
  }
  return full;
}

function makeSampleDishes(): PublicDishDto[] {
  return [
    {
      id: "33333333-3333-4333-8333-000000000001",
      name: "Prato com 3D",
      description: "Risoto cremoso com cogumelos frescos.",
      priceCents: 6200,
      category: "prato_principal",
      coverImageUrl: "https://cdn.example.com/com-3d.jpg",
      publishedModel: {
        artifactId: "99999999-9999-4999-8999-000000000001",
        artifactVersion: 1,
        sha256Hex: "a".repeat(64),
        byteSize: 1_400_000,
        dimensions: {
          widthMeters: 0.26,
          heightMeters: 0.08,
          depthMeters: 0.26,
          min: [-0.13, 0, -0.13],
          max: [0.13, 0.08, 0.13],
          centeredBaseAtOrigin: true,
        },
        url: `/api/public/tables/${TOKEN}/models/99999999-9999-4999-8999-000000000001`,
      },
    },
    {
      id: "33333333-3333-4333-8333-000000000002",
      name: "Prato Apenas 2D",
      description: "Sobremesa artesanal da casa.",
      priceCents: 3800,
      category: "sobremesa",
      coverImageUrl: "https://cdn.example.com/apenas-2d.jpg",
      publishedModel: null,
    },
    {
      id: "33333333-3333-4333-8333-000000000003",
      name: "Prato Sem Foto",
      description: "Entrada do dia.",
      priceCents: 2400,
      category: "entrada",
      coverImageUrl: null,
      publishedModel: null,
    },
  ];
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function parseFallbackPostCategories(
  calls: ReadonlyArray<readonly [input: RequestInfo | URL, init?: RequestInit | undefined]>,
): string[] {
  const categories: string[] = [];
  for (const [input, init] of calls) {
    const url = getRequestUrl(input);
    if (url.includes("/viewer-fallback")) {
      const bodyRaw =
        typeof init?.body === "string" ? init.body : input instanceof Request ? null : null;
      if (bodyRaw) {
        const parsed = JSON.parse(bodyRaw) as { category?: string };
        if (parsed.category) categories.push(parsed.category);
      }
    }
  }
  return categories;
}

beforeEach(() => {
  setNavigatorEnvironment({ userAgent: originalUserAgent, onLine: true, webglSupported: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window.navigator, "userAgent", {
    value: originalUserAgent,
    configurable: true,
  });
  if (originalOnLineDescriptor) {
    Object.defineProperty(Navigator.prototype, "onLine", originalOnLineDescriptor);
  }
  Object.defineProperty(window.navigator, "onLine", {
    value: true,
    configurable: true,
  });
  if (originalGetContextDescriptor) {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", originalGetContextDescriptor);
  }
  if (originalWebglDescriptor) {
    Object.defineProperty(window, "WebGLRenderingContext", originalWebglDescriptor);
  } else {
    Object.defineProperty(window, "WebGLRenderingContext", {
      value: undefined,
      configurable: true,
    });
  }
});

describe("PublicMenuView 2D primary fallback, zoom dialog, and aggregated failure telemetry", () => {
  it("does not mount an AR viewer on menu open and explains camera access only after explicit intent", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          restaurantName: "Restaurante Piloto",
          tableName: "04",
          dishes: makeSampleDishes(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<PublicMenuView token={TOKEN} />);
    await waitFor(() => expect(screen.getByText("Prato com 3D")).toBeTruthy());

    expect(document.querySelector("model-viewer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));

    expect(await screen.findByText(/posicionar o prato na mesa/)).toBeTruthy();
    expect(document.querySelector("model-viewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preparando experiência de AR…" })).toBeTruthy();
    expect(screen.getByText("Prato Apenas 2D")).toBeTruthy();
  });

  it.each([
    ["Safari iOS", SAFARI_IOS_UA],
    ["Chrome Android", CHROME_ANDROID_UA],
  ])(
    "keeps native AR available after explicit intent and preserves 2D photo, zoom, name, and price when %s lacks WebGL support",
    async (_platform, userAgent) => {
      setNavigatorEnvironment({ userAgent, onLine: true, webglSupported: false });
      const dishes = makeSampleDishes();
      const recordedBodies: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        if (url.includes("/viewer-fallback")) {
          if (typeof init?.body === "string") recordedBodies.push(init.body);
          else if (input instanceof Request) recordedBodies.push(await input.clone().text());
          return new Response(null, { status: 204 });
        }
        return new Response(
          JSON.stringify({
            restaurantName: "Restaurante Piloto",
            tableName: "04",
            dishes,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      render(<PublicMenuView token={TOKEN} />);

      await waitFor(() => expect(screen.getByText("Prato com 3D")).toBeTruthy());
      expect(screen.getByText("Prato Apenas 2D")).toBeTruthy();
      expect(screen.getByText("Prato Sem Foto")).toBeTruthy();
      expect(screen.getByLabelText("Foto indisponível: Prato Sem Foto")).toBeTruthy();

      // Native AR can still be attempted after the explicit action even without WebGL.
      const arButton = screen.getByRole("button", { name: "Ver na mesa" }) as HTMLButtonElement;
      expect(arButton.disabled).toBe(false);

      // 2D-only dish disables 3D action and explains model unavailability
      const unavailableButtons = screen.getAllByRole("button", {
        name: "3D indisponível",
      }) as HTMLButtonElement[];
      expect(unavailableButtons).toHaveLength(2);
      expect(unavailableButtons[0]?.disabled).toBe(true);
      expect(
        screen.getAllByText("Modelo 3D ainda não disponível para este prato.").length,
      ).toBeGreaterThanOrEqual(1);

      // Aggregated fallback event is sent once with unsupported_device
      await waitFor(() => expect(recordedBodies).toHaveLength(1));
      expect(JSON.parse(recordedBodies[0] ?? "{}")).toEqual({ category: "unsupported_device" });

      // Customer can open large photo with zoom and inspect dish info on mobile
      fireEvent.click(screen.getByRole("button", { name: "Ampliar foto de Prato com 3D" }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Prato com 3D")).toBeTruthy();
      expect(within(dialog).getByText("Risoto cremoso com cogumelos frescos.")).toBeTruthy();
      expect(within(dialog).getByText(/62,00/)).toBeTruthy();
      expect(within(dialog).getByText("Zoom: 100%")).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("button", { name: "Aumentar zoom (+)" }));
      expect(within(dialog).getByText("Zoom: 150%")).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("button", { name: "Resetar zoom" }));
      expect(within(dialog).getByText("Zoom: 100%")).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each([
    {
      scenario: "missing model (HTTP 404)",
      expectedCategory: "model_missing",
      expectedCopy: "A visualização interativa deste prato não está disponível no momento",
      permanent: true,
      respondModel: () => new Response("Not Found", { status: 404 }),
    },
    {
      scenario: "corrupted GLB payload",
      expectedCategory: "model_corrupt",
      expectedCopy: "Não foi possível abrir a visualização interativa deste prato",
      permanent: true,
      respondModel: () =>
        new Response(buildGlbBytes({ asset: { version: "2.0" } }, { truncateBytes: 6 }), {
          status: 200,
          headers: { "Content-Type": "model/gltf-binary" },
        }),
    },
    {
      scenario: "unsupported 3D format",
      expectedCategory: "unsupported_format",
      expectedCopy: "Este formato de visualização não é compatível com seu aparelho",
      permanent: true,
      respondModel: () =>
        new Response(
          buildGlbBytes({
            asset: { version: "2.0" },
            extensionsRequired: ["KHR_draco_mesh_compression"],
          }),
          { status: 200, headers: { "Content-Type": "model/gltf-binary" } },
        ),
    },
    {
      scenario: "permission denied (HTTP 403)",
      expectedCategory: "permission_denied",
      expectedCopy: "A permissão necessária para abrir a visualização foi negada",
      permanent: false,
      respondModel: () => new Response(null, { status: 403 }),
    },
    {
      scenario: "insufficient memory while reading buffer",
      expectedCategory: "out_of_memory",
      expectedCopy: "Memória insuficiente no aparelho para a visualização interativa",
      permanent: false,
      respondModel: () => {
        const res = new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        vi.spyOn(res, "arrayBuffer").mockRejectedValue(
          new RangeError("Array buffer allocation failed"),
        );
        return res;
      },
    },
  ])(
    "handles $scenario without leaking technical details, offers immediate 2D return, logs telemetry, and keeps other dishes accessible",
    async ({ expectedCategory, expectedCopy, permanent, respondModel }) => {
      const dishes = makeSampleDishes();
      const recordedCategories: string[] = [];

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = getRequestUrl(input);
        if (url.includes("/viewer-fallback")) {
          const raw =
            typeof init?.body === "string"
              ? init.body
              : input instanceof Request
                ? await input.clone().text()
                : "{}";
          const parsed = JSON.parse(raw) as { category?: string };
          if (parsed.category) recordedCategories.push(parsed.category);
          return new Response(null, { status: 204 });
        }
        if (url.includes("/models/")) {
          return respondModel();
        }
        return new Response(
          JSON.stringify({
            restaurantName: "Restaurante Piloto",
            tableName: "04",
            dishes,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      render(<PublicMenuView token={TOKEN} />);
      await waitFor(() => expect(screen.getByText("Prato com 3D")).toBeTruthy());

      fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));

      const fallbackRegion = await screen.findByRole("region", {
        name: "Visualização 2D de Prato com 3D",
      });
      const alertText = within(fallbackRegion).getByRole("alert").textContent ?? "";
      expect(alertText).toContain(expectedCopy);
      // Must never leak technical terms or raw exception details to customer
      expect(alertText).not.toMatch(/GLB|WebGL|404|403|RangeError|KHR_draco|allocation/i);

      await waitFor(() => {
        const seen = [...recordedCategories, ...parseFallbackPostCategories(fetchSpy.mock.calls)];
        expect(seen).toContain(expectedCategory);
      });

      // Immediate return to 2D closes the failed panel and keeps photo/name/price intact
      fireEvent.click(
        within(fallbackRegion).getByRole("button", { name: "Voltar para visualização 2D" }),
      );
      expect(screen.queryByRole("region", { name: "Visualização 2D de Prato com 3D" })).toBeNull();

      const view3dAfterClose = screen.getByRole("button", {
        name: permanent ? "Ver em 3D" : "Ver na mesa",
      }) as HTMLButtonElement;
      expect(view3dAfterClose.disabled).toBe(permanent);

      // Navigating and inspecting another dish still works completely uninterrupted
      fireEvent.click(screen.getByRole("button", { name: "Ampliar foto de Prato Apenas 2D" }));
      const otherDishDialog = screen.getByRole("dialog");
      expect(within(otherDishDialog).getByText("Prato Apenas 2D")).toBeTruthy();
      expect(within(otherDishDialog).getByText(/38,00/)).toBeTruthy();
    },
  );

  it("handles offline runtime failure after menu load and flushes queued fallback telemetry when connection returns", async () => {
    const dishes = makeSampleDishes();
    const recordedCategories: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = getRequestUrl(input);
      if (url.includes("/viewer-fallback")) {
        if (!navigator.onLine) {
          throw new TypeError("Failed to fetch");
        }
        const raw =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "{}";
        const parsed = JSON.parse(raw) as { category?: string };
        if (parsed.category) recordedCategories.push(parsed.category);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/models/")) {
        throw new TypeError("Load failed");
      }
      return new Response(
        JSON.stringify({
          restaurantName: "Restaurante Piloto",
          tableName: "04",
          dishes,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    render(<PublicMenuView token={TOKEN} />);
    await waitFor(() => expect(screen.getByText("Prato com 3D")).toBeTruthy());

    // Customer loses connectivity inside restaurant before tapping 3D
    setNavigatorEnvironment({ onLine: false, webglSupported: true });
    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));

    const fallbackRegion = await screen.findByRole("region", {
      name: "Visualização 2D de Prato com 3D",
    });
    expect(within(fallbackRegion).getByRole("alert").textContent).toContain(
      "Você está sem conexão no momento. Exibindo a foto do prato.",
    );
    expect(recordedCategories).toHaveLength(0);

    // Can open photo zoom directly from fallback card while offline
    fireEvent.click(within(fallbackRegion).getByRole("button", { name: "Ampliar foto com zoom" }));
    expect(within(screen.getByRole("dialog")).getByText("Prato com 3D")).toBeTruthy();

    // Connection returns: queued offline fallback event flushes automatically
    setNavigatorEnvironment({ onLine: true, webglSupported: true });
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(recordedCategories).toEqual(["offline"]));
  });

  it("isolates unexpected lazy/render crashes via ViewerErrorBoundary without blanking the page", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failures: ViewerFailureInfo[] = [];

    function CrashingLazyChild(): React.ReactElement {
      throw new Error("ChunkLoadError: Loading chunk ModelPreviewViewer failed");
    }

    render(
      <div>
        <h2>Restante do cardápio visível</h2>
        <ViewerErrorBoundary
          fallback={<p role="alert">Retorno imediato 2D</p>}
          onFailure={(info) => failures.push(info)}
        >
          <Suspense fallback={<p>Carregando…</p>}>
            <CrashingLazyChild />
          </Suspense>
        </ViewerErrorBoundary>
      </div>,
    );

    expect(screen.getByText("Restante do cardápio visível")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Retorno imediato 2D");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.category).toBe("runtime_error");
    consoleError.mockRestore();
  });

  it("classifies DOM permissions, WebGL context loss, Safari/Chrome network errors, and binary GLB checks accurately", () => {
    expect(
      classifyViewerException(
        new DOMException("Permission denied by user", "NotAllowedError"),
        true,
      ),
    ).toBe("permission_denied");
    expect(classifyViewerException(new Error("WebGL context lost"), true)).toBe("out_of_memory");
    expect(classifyViewerException(new TypeError("Load failed"), true)).toBe("network_error");
    expect(classifyViewerException(new TypeError("Failed to fetch"), false)).toBe("offline");

    expect(inspectGlbPayload(new ArrayBuffer(0), "model/gltf-binary")).toBe("model_missing");
    expect(inspectGlbPayload(new TextEncoder().encode("<html></html>").buffer, "text/html")).toBe(
      "unsupported_format",
    );
    expect(
      inspectGlbPayload(buildGlbBytes({ asset: { version: "1.0" } }, { version: 1 }).buffer, null),
    ).toBe("unsupported_format");
    expect(
      inspectGlbPayload(
        buildGlbBytes({
          asset: { version: "2.0" },
          extensionsRequired: ["EXT_meshopt_compression"],
        }).buffer,
        "model/gltf-binary",
      ),
    ).toBeNull();
  });
});
