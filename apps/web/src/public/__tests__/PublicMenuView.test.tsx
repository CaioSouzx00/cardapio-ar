import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicDishDto } from "@cardapio/contracts";
import { PublicMenuView } from "../PublicMenuView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TOKEN = "A".repeat(43);

describe("PublicMenuView 3D availability and 2D fallback", () => {
  it("renders 2D dish cards without broken AR button when no GLB is published and opens 3D viewer when published", async () => {
    const dishes: PublicDishDto[] = [
      {
        id: "33333333-3333-4333-8333-000000000001",
        name: "Prato com 3D",
        description: "Descrição com modelo publicado.",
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
        description: "Descrição sem modelo 3D.",
        priceCents: 3800,
        category: "sobremesa",
        coverImageUrl: "https://cdn.example.com/apenas-2d.jpg",
        publishedModel: null,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/models/")) {
        return new Response(null, { status: 500 });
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

    // Both 2D cover photos are rendered independently of 3D state
    expect(screen.getByAltText("Prato com 3D")).toBeTruthy();
    expect(screen.getByAltText("Prato Apenas 2D")).toBeTruthy();

    // Only the published dish shows a 3D button; the 2D-only dish has no broken AR/3D button
    const viewButtons = screen.getAllByRole("button", { name: "Ver em 3D" });
    expect(viewButtons).toHaveLength(1);

    // Clicking "Ver em 3D" opens the 3D panel and keeps 2D fallback if WebGL/GLB fetch fails
    fireEvent.click(viewButtons[0]!);
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Visualização 3D de Prato com 3D" })).toBeTruthy(),
    );
    await waitFor(() =>
      expect(screen.getByText("Não foi possível carregar o arquivo GLB.")).toBeTruthy(),
    );
    expect(screen.getAllByAltText("Prato com 3D").length).toBeGreaterThanOrEqual(2);
  });
});
