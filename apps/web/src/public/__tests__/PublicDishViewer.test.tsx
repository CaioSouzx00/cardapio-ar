import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@google/model-viewer", () => ({}));
import { PublicDishViewer } from "../PublicDishViewer";

afterEach(cleanup);

function getViewer(): HTMLElement & { canActivateAR: boolean; activateAR: () => void } {
  const viewer = document.querySelector("model-viewer");
  if (!viewer) throw new Error("model-viewer was not rendered");
  return viewer as HTMLElement & { canActivateAR: boolean; activateAR: () => void };
}

function setArAvailable(viewer: ReturnType<typeof getViewer>, available: boolean): void {
  Object.defineProperty(viewer, "canActivateAR", { configurable: true, value: available });
  viewer.dispatchEvent(new Event("load"));
}

describe("PublicDishViewer", () => {
  it("shows the GLB preview with fixed scale and launches AR only after the explicit button press", async () => {
    const activateAR = vi.fn();
    const onArStarted = vi.fn();
    render(
      <PublicDishViewer
        modelUrl="https://cdn.example.com/dish.glb"
        dishName="Prato"
        selectionStartedAt={performance.now()}
        onVisible={vi.fn()}
        onFailure={vi.fn()}
        onArStarted={onArStarted}
      />,
    );

    const viewer = getViewer();
    Object.defineProperty(viewer, "activateAR", { configurable: true, value: activateAR });
    expect(viewer.getAttribute("src")).toBe("https://cdn.example.com/dish.glb");
    expect(viewer.getAttribute("ar-modes")).toBe("scene-viewer quick-look");
    expect(viewer.getAttribute("ar-placement")).toBe("floor");
    expect(viewer.getAttribute("ar-scale")).toBe("fixed");
    expect(viewer.hasAttribute("camera-controls")).toBe(true);
    expect(activateAR).not.toHaveBeenCalled();

    setArAvailable(viewer, true);
    const button = await screen.findByRole("button", { name: "Abrir na câmera" });
    expect(activateAR).not.toHaveBeenCalled();
    expect(onArStarted).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(activateAR).toHaveBeenCalledOnce();
    expect(onArStarted).toHaveBeenCalledOnce();
  });

  it("keeps the 3D preview available and explains when AR cannot be opened", async () => {
    const onArUnavailable = vi.fn();
    render(
      <PublicDishViewer
        modelUrl="https://cdn.example.com/dish.glb"
        dishName="Prato"
        selectionStartedAt={performance.now()}
        onVisible={vi.fn()}
        onFailure={vi.fn()}
        onArUnavailable={onArUnavailable}
      />,
    );
    const viewer = getViewer();
    setArAvailable(viewer, false);

    expect((await screen.findByRole("status")).textContent).toContain(
      "AR não está disponível neste aparelho. Você ainda pode girar o prato em 3D.",
    );
    expect(viewer).toBeTruthy();
    expect(onArUnavailable).toHaveBeenCalledOnce();
    expect(
      (screen.getByRole("button", { name: "Abrir na câmera" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("returns to the 3D preview when the native AR experience is cancelled", async () => {
    render(
      <PublicDishViewer
        modelUrl="https://cdn.example.com/dish.glb"
        dishName="Prato"
        selectionStartedAt={performance.now()}
        onVisible={vi.fn()}
        onFailure={vi.fn()}
      />,
    );
    const viewer = getViewer();
    Object.defineProperty(viewer, "activateAR", { configurable: true, value: vi.fn() });
    setArAvailable(viewer, true);
    fireEvent.click(await screen.findByRole("button", { name: "Abrir na câmera" }));
    await screen.findByText("Abrindo a experiência de AR…");

    viewer.dispatchEvent(new CustomEvent("ar-status", { detail: { status: "not-presenting" } }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Experiência encerrada."),
    );
    expect(viewer.isConnected).toBe(true);
  });

  it("reuses the mounted viewer when switching models and reports the visible time", async () => {
    const onVisible = vi.fn();
    const initialProps = {
      modelUrl: "https://cdn.example.com/first.glb",
      dishName: "Primeiro prato",
      selectionStartedAt: performance.now() - 30,
      onVisible,
      onFailure: vi.fn(),
    };
    const view = render(<PublicDishViewer {...initialProps} />);
    const viewer = getViewer();
    setArAvailable(viewer, true);
    await waitFor(() => expect(onVisible).toHaveBeenCalledOnce());

    onVisible.mockClear();
    const switchStartedAt = performance.now();
    view.rerender(
      <PublicDishViewer
        {...initialProps}
        modelUrl="https://cdn.example.com/second.glb"
        dishName="Segundo prato"
        selectionStartedAt={switchStartedAt}
      />,
    );

    expect(getViewer()).toBe(viewer);
    expect(viewer.getAttribute("src")).toBe("https://cdn.example.com/second.glb");
    setArAvailable(viewer, true);
    expect(onVisible).toHaveBeenCalledOnce();
    expect(onVisible.mock.calls[0]?.[0]).toBeLessThan(1500);
  });

  it("routes model load failures to the public 2D fallback handler", async () => {
    const onFailure = vi.fn();
    render(
      <PublicDishViewer
        modelUrl="https://cdn.example.com/missing.glb"
        dishName="Prato"
        selectionStartedAt={performance.now()}
        onVisible={vi.fn()}
        onFailure={onFailure}
      />,
    );

    getViewer().dispatchEvent(new Event("error"));
    await waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
    expect(onFailure.mock.calls[0]?.[0].category).toBe("network_error");
  });
});
