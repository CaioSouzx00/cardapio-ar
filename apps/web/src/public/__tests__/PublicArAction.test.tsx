import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicArAction } from "../PublicArAction";

afterEach(cleanup);

describe("PublicArAction", () => {
  it("activates the platform viewer only after the customer presses the AR button", async () => {
    const onUnsupported = vi.fn();
    const activateAR = vi.fn();
    render(
      <PublicArAction
        modelUrl="https://cdn.example.com/dish.glb"
        dishName="Prato"
        onUnsupported={onUnsupported}
        onCancelled={vi.fn()}
      />,
    );

    const viewer = document.querySelector("model-viewer") as HTMLElement & {
      canActivateAR: boolean;
      activateAR: () => void;
    };
    Object.defineProperty(viewer, "canActivateAR", { value: true, configurable: true });
    Object.defineProperty(viewer, "activateAR", { value: activateAR, configurable: true });
    viewer.dispatchEvent(new Event("load"));

    const launchButton = await screen.findByRole("button", { name: "Abrir na câmera" });
    expect(activateAR).not.toHaveBeenCalled();
    fireEvent.click(launchButton);
    expect(activateAR).toHaveBeenCalledOnce();
    expect(onUnsupported).not.toHaveBeenCalled();
  });

  it("returns unsupported or denied native launches to the 2D fallback callback", async () => {
    const onUnsupported = vi.fn();
    render(
      <PublicArAction
        modelUrl="https://cdn.example.com/dish.glb"
        dishName="Prato"
        onUnsupported={onUnsupported}
        onCancelled={vi.fn()}
      />,
    );

    const viewer = document.querySelector("model-viewer") as HTMLElement & {
      canActivateAR: boolean;
    };
    Object.defineProperty(viewer, "canActivateAR", { value: false, configurable: true });
    viewer.dispatchEvent(new Event("load"));
    await waitFor(() => expect(onUnsupported).toHaveBeenCalledOnce());
  });
});
