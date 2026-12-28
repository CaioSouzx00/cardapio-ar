import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicDishDto } from "@cardapio/contracts";
import { usePublicDishPrefetch } from "../usePublicDishPrefetch";

afterEach(() => {
  cleanup();
  document.head
    .querySelectorAll('link[data-dish-prefetch="true"]')
    .forEach((link) => link.remove());
  Reflect.deleteProperty(navigator, "connection");
  Reflect.deleteProperty(navigator, "deviceMemory");
});

function makeDish(id: string, modelByteSize = 1_000_000): PublicDishDto {
  return {
    id,
    name: `Prato ${id}`,
    description: `Descrição ${id}`,
    priceCents: 2500,
    category: "prato_principal",
    coverImageUrl: `https://cdn.example.com/${id}.jpg`,
    publishedModel: {
      artifactId: `99999999-9999-4999-8999-${id.padStart(12, "0")}`,
      artifactVersion: 1,
      sha256Hex: "a".repeat(64),
      byteSize: modelByteSize,
      dimensions: {
        widthMeters: 0.26,
        heightMeters: 0.08,
        depthMeters: 0.26,
        min: [-0.13, 0, -0.13],
        max: [0.13, 0.08, 0.13],
        centeredBaseAtOrigin: true,
      },
      url: `/api/public/tables/${"A".repeat(43)}/models/${id}`,
    },
  };
}

describe("usePublicDishPrefetch", () => {
  it("keeps at most one intended dish model and photo in browser prefetch hints", () => {
    const { result } = renderHook(() => usePublicDishPrefetch());
    const first = makeDish("00000000-0000-4000-8000-000000000001");
    const second = makeDish("00000000-0000-4000-8000-000000000002");

    act(() => result.current(first));
    const firstLinks = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]')];
    expect(firstLinks).toHaveLength(2);
    expect(firstLinks.some((link) => link.href.endsWith(`/${first.id}`))).toBe(true);
    expect(firstLinks.some((link) => link.href.endsWith(`/${first.id}.jpg`))).toBe(true);

    act(() => result.current(first));
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(2);

    act(() => result.current(second));
    const currentLinks = [
      ...document.head.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]'),
    ];
    expect(currentLinks).toHaveLength(2);
    expect(currentLinks.every((link) => link.href.includes("000000000002"))).toBe(true);
  });

  it("skips model prefetch on data saver, low memory, offline, or a model over the byte budget", () => {
    const { result } = renderHook(() => usePublicDishPrefetch());
    const dish = makeDish("00000000-0000-4000-8000-000000000003");
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true, effectiveType: "4g" },
    });

    act(() => result.current(dish));
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);

    Reflect.deleteProperty(navigator, "connection");
    Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 1 });
    act(() => result.current(dish));
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);

    Reflect.deleteProperty(navigator, "deviceMemory");
    act(() => result.current(makeDish(dish.id, 3 * 1024 * 1024 + 1)));
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);

    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: false, effectiveType: "slow-2g" },
    });
    act(() => result.current(dish));
    expect(document.head.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);
  });
});
