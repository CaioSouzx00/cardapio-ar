import React, { Suspense } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@google/model-viewer", () => ({}));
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
    if (url.includes("/events")) {
      const bodyRaw =
        typeof init?.body === "string" ? init.body : input instanceof Request ? null : null;
      if (bodyRaw) {
        const parsed = JSON.parse(bodyRaw) as {
          eventName?: string;
          fallbackCategory?: string;
        };
        if (parsed.eventName === "fallback_shown" && parsed.fallbackCategory) {
          categories.push(parsed.fallbackCategory);
        }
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
  it("records menu opening, dish consultation, and 3D intent without waiting for analytics", async () => {
    const recordedEvents: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = getRequestUrl(input);
      if (url.includes("/events")) {
        const raw =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "{}";
        const event = JSON.parse(raw) as { eventName?: string };
        if (event.eventName) recordedEvents.push(event.eventName);
        return new Promise<Response>(() => undefined);
      }
      return new Response(
        JSON.stringify({
          restaurantName: "Restaurante Piloto",
          tableName: "04",
          dishes: makeSampleDishes(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    render(<PublicMenuView token={TOKEN} />);
    await screen.findByText("Prato com 3D");
    await waitFor(() => expect(recordedEvents).toContain("menu_opened"));

    fireEvent.click(screen.getAllByRole("button", { name: "Ver detalhes e foto" })[0]!);
    await waitFor(() => expect(recordedEvents).toContain("dish_viewed"));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));
    await waitFor(() => expect(recordedEvents).toContain("view_3d_clicked"));
  });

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

    expect(await screen.findByText(/superfície plana/)).toBeTruthy();
    expect(document.querySelector("model-viewer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preparando experiência de AR…" })).toBeTruthy();
    expect(screen.getByText("Prato Apenas 2D")).toBeTruthy();
  });

  it("switches the single mounted viewer between dishes and records selection-to-visible time", async () => {
    const dishes = makeSampleDishes();
    const firstModel = dishes[0]?.publishedModel;
    const secondDish = dishes[1];
    if (!firstModel || !secondDish) throw new Error("sample dishes are incomplete");
    dishes[1] = {
      ...secondDish,
      publishedModel: {
        ...firstModel,
        artifactId: "99999999-9999-4999-8999-000000000002",
        url: `/api/public/tables/${TOKEN}/models/99999999-9999-4999-8999-000000000002`,
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ restaurantName: "Restaurante Piloto", tableName: "04", dishes }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<PublicMenuView token={TOKEN} />);
    await screen.findByText("Prato com 3D");
    fireEvent.click(screen.getAllByRole("button", { name: "Ver na mesa" })[0]!);
    const viewer = await waitFor(() => {
      const element = document.querySelector("model-viewer");
      if (!element) throw new Error("model-viewer was not mounted");
      return element;
    });
    Object.defineProperty(viewer, "canActivateAR", { configurable: true, value: true });
    viewer.dispatchEvent(new Event("load"));

    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));
    expect(document.querySelector("model-viewer")).toBe(viewer);
    expect(viewer.getAttribute("src")).toContain("000000000002");
    viewer.dispatchEvent(new Event("load"));

    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));
    expect(document.querySelector("model-viewer")).toBe(viewer);
    expect(viewer.getAttribute("src")).toContain("99999999-9999-4999-8999-000000000001");
    viewer.dispatchEvent(new Event("load"));

    const metrics = performance.getEntriesByName("public-menu.selection-to-visible");
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.duration).toBeGreaterThanOrEqual(0);
  });

  it("prefetches only the dish under pointer or keyboard intent and replaces the previous candidate", async () => {
    const dishes = makeSampleDishes();
    const firstModel = dishes[0]?.publishedModel;
    const secondDish = dishes[1];
    if (!firstModel || !secondDish) throw new Error("sample dishes are incomplete");
    dishes[1] = {
      ...secondDish,
      publishedModel: {
        ...firstModel,
        artifactId: "99999999-9999-4999-8999-000000000002",
        url: `/api/public/tables/${TOKEN}/models/99999999-9999-4999-8999-000000000002`,
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ restaurantName: "Restaurante Piloto", tableName: "04", dishes }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    render(<PublicMenuView token={TOKEN} />);
    await screen.findByText("Prato com 3D");
    expect(document.head.querySelectorAll('link[data-dish-prefetch="true"]')).toHaveLength(0);

    const dishButtons = screen.getAllByRole("button", { name: "Ver na mesa" });
    fireEvent.pointerEnter(dishButtons[0]!);
    expect(document.head.querySelectorAll('link[data-dish-prefetch="true"]')).toHaveLength(2);
    fireEvent.focus(dishButtons[1]!);
    const hints = [
      ...document.head.querySelectorAll<HTMLLinkElement>('link[data-dish-prefetch="true"]'),
    ];
    expect(hints).toHaveLength(2);
    expect(hints.some((hint) => hint.href.includes("000000000002"))).toBe(true);
    expect(hints.some((hint) => hint.href.endsWith("/apenas-2d.jpg"))).toBe(true);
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
        if (url.includes("/events")) {
          if (typeof init?.body === "string") {
            const body = JSON.parse(init.body) as { eventName?: string };
            if (body.eventName === "fallback_shown") recordedBodies.push(init.body);
          } else if (input instanceof Request) {
            const raw = await input.clone().text();
            const body = JSON.parse(raw) as { eventName?: string };
            if (body.eventName === "fallback_shown") recordedBodies.push(raw);
          }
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
      const fallbackEvent = JSON.parse(recordedBodies[0] ?? "{}") as {
        schemaVersion?: number;
        eventId?: string;
        eventName?: string;
        fallbackCategory?: string;
      };
      expect(fallbackEvent).toMatchObject({
        schemaVersion: 1,
        eventName: "fallback_shown",
        fallbackCategory: "unsupported_device",
      });
      expect(fallbackEvent.eventId).toMatch(/^[0-9a-f-]{36}$/);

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

  it("returns a model load error to 2D and keeps other dishes available", async () => {
    const dishes = makeSampleDishes();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = getRequestUrl(input);
      if (url.includes("/events")) return new Response(null, { status: 204 });
      if (url.includes("/models/")) return new Response(null, { status: 404 });
      return new Response(
        JSON.stringify({ restaurantName: "Restaurante Piloto", tableName: "04", dishes }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    render(<PublicMenuView token={TOKEN} />);
    await waitFor(() => expect(screen.getByText("Prato com 3D")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Ver na mesa" }));

    const viewer = await waitFor(() => {
      const element = document.querySelector("model-viewer");
      if (!element) throw new Error("model-viewer was not mounted");
      return element;
    });
    viewer.dispatchEvent(new Event("error"));

    const fallbackRegion = await screen.findByRole("region", {
      name: "Visualização 2D de Prato com 3D",
    });
    const alertText = within(fallbackRegion).getByRole("alert").textContent ?? "";
    expect(alertText).toContain("Não foi possível carregar");
    expect(alertText).not.toMatch(/GLB|WebGL|404|RangeError/i);
    await waitFor(() =>
      expect(parseFallbackPostCategories(fetchSpy.mock.calls)).toContain("network_error"),
    );

    fireEvent.click(
      within(fallbackRegion).getByRole("button", { name: "Voltar para visualização 2D" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Ampliar foto de Prato Apenas 2D" }));
    expect(within(screen.getByRole("dialog")).getByText("Prato Apenas 2D")).toBeTruthy();
  });

  it("handles offline runtime failure after menu load and flushes queued fallback telemetry when connection returns", async () => {
    const dishes = makeSampleDishes();
    const recordedCategories: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = getRequestUrl(input);
      if (url.includes("/events")) {
        if (!navigator.onLine) {
          throw new TypeError("Failed to fetch");
        }
        const raw =
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "{}";
        const parsed = JSON.parse(raw) as {
          eventName?: string;
          fallbackCategory?: string;
        };
        if (parsed.eventName === "fallback_shown" && parsed.fallbackCategory) {
          recordedCategories.push(parsed.fallbackCategory);
        }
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
    const viewer = await waitFor(() => {
      const element = document.querySelector("model-viewer");
      if (!element) throw new Error("model-viewer was not mounted");
      return element;
    });
    viewer.dispatchEvent(new Event("error"));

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
