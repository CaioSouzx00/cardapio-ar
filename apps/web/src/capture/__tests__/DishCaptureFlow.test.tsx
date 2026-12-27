import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_REQUIRED_SLOTS } from "@cardapio/contracts";
import { CaptureApiError } from "../services/capture-client";
import { DishCaptureFlow } from "../DishCaptureFlow";
import type { LocalDraftPhoto } from "../services/draft-storage";
import {
  createFakeCaptureApi,
  makeDraftPhoto,
  MemoryDraftStore,
  mockCameraEnvironment,
  TEST_DISH,
} from "./test-fixtures";

beforeEach(() => {
  mockCameraEnvironment();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function completePrepChecklist() {
  for (const checkbox of screen.getAllByRole("checkbox")) {
    fireEvent.click(checkbox);
  }
}

describe("DishCaptureFlow mobile-first guided capture", () => {
  it("guides preparation with non-technical checklist before enabling the camera", () => {
    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={new MemoryDraftStore()}
        captureApi={createFakeCaptureApi()}
      />,
    );

    const startButton = screen.getByRole("button", {
      name: "Iniciar câmera guiada",
    }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    completePrepChecklist();
    expect(startButton.disabled).toBe(false);
  });

  it("handles camera permission denial, invalid fallback files, and orientation changes", async () => {
    const { getUserMedia } = mockCameraEnvironment({ denyPermission: true });

    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={new MemoryDraftStore()}
        captureApi={createFakeCaptureApi()}
      />,
    );
    completePrepChecklist();
    fireEvent.click(screen.getByRole("button", { name: "Iniciar câmera guiada" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Permissão da câmera negada"),
    );
    expect(getUserMedia).toHaveBeenCalled();

    const fileInput = screen.getByLabelText("Selecionar foto alternativa") as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["%PDF-1.4"], "doc.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(screen.getByText(/Formato inválido/i)).toBeTruthy());

    fireEvent.change(fileInput, { target: { files: [] } });
    expect(screen.getByRole("button", { name: /Revisar \(0\)/i })).toBeTruthy();

    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    fireEvent(window, new Event("orientationchange"));
    await waitFor(() => expect(screen.getByText(/Retrato/)).toBeTruthy());
  });

  it("blocks incomplete submission, supports removing and retaking photos, and submits complete sets", async () => {
    const store = new MemoryDraftStore();
    const photos: Record<string, LocalDraftPhoto> = {};
    for (const slot of CAPTURE_REQUIRED_SLOTS.slice(0, 19)) {
      photos[slot.slotKey] = makeDraftPhoto(slot.slotKey);
    }
    store.record = {
      dishId: TEST_DISH.id,
      serverCaptureId: null,
      checklistConfirmed: true,
      activeSlotKey: "top_02",
      photos,
      updatedAt: "2026-12-25T12:00:00.000Z",
    };

    const api = createFakeCaptureApi();
    render(
      <DishCaptureFlow dish={TEST_DISH} onBack={vi.fn()} draftStore={store} captureApi={api} />,
    );

    await waitFor(() => expect(screen.getByText("Captura em andamento retomada")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Revisar (19)" }));

    const submitButton = screen.getByRole("button", {
      name: "Enviar conjunto de fotos",
    }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);
    expect(screen.getByText("Envio bloqueado: conjunto incompleto")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Remover" })[0]!);
    await waitFor(() =>
      expect(
        screen.getByText(/18 de 20 fotos mínimas · Faltam 2 posições obrigatórias/i),
      ).toBeTruthy(),
    );

    for (let step = 0; step < 2; step += 1) {
      fireEvent.click(screen.getAllByRole("button", { name: "Capturar" })[0]!);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Capturar foto" })).not.toHaveProperty(
          "disabled",
          true,
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Capturar foto" }));
      await waitFor(() =>
        expect(screen.getByRole("heading", { name: "Revisão antes do envio" })).toBeTruthy(),
      );
    }

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Enviar conjunto de fotos" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Enviar conjunto de fotos" }));

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Captura enviada com sucesso" })).toBeTruthy(),
    );
    expect(api.uploadCapturePhotoSlot).toHaveBeenCalledTimes(20);
    expect(api.submitServerCapture).toHaveBeenCalledTimes(1);
    expect(store.removed).toBe(true);
  });

  it("handles tab interruption and lets the manager resume camera without losing saved photos", async () => {
    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={new MemoryDraftStore()}
        captureApi={createFakeCaptureApi()}
      />,
    );
    completePrepChecklist();
    fireEvent.click(screen.getByRole("button", { name: "Iniciar câmera guiada" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Capturar foto" })).not.toHaveProperty(
        "disabled",
        true,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Capturar foto" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Revisar \(1\)/i })).toBeTruthy(),
    );

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(screen.getByText("Captura pausada ao sair da tela")).toBeTruthy());

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Retomar câmera" }));
    await waitFor(() => expect(screen.queryByText("Captura pausada ao sair da tela")).toBeNull());
  });

  it("preserves local draft and displays authoritative error if backend rejects submission", async () => {
    const store = new MemoryDraftStore();
    const photos: Record<string, LocalDraftPhoto> = {};
    for (const slot of CAPTURE_REQUIRED_SLOTS) photos[slot.slotKey] = makeDraftPhoto(slot.slotKey);
    store.record = {
      dishId: TEST_DISH.id,
      serverCaptureId: null,
      checklistConfirmed: true,
      activeSlotKey: "top_02",
      photos,
      updatedAt: "2026-12-25T12:00:00.000Z",
    };

    const api = createFakeCaptureApi();
    api.submitServerCapture = vi.fn(async () => {
      throw new CaptureApiError(
        "capture_incomplete",
        "O servidor bloqueou o envio porque o conjunto de fotos ainda está incompleto.",
      );
    });

    render(
      <DishCaptureFlow dish={TEST_DISH} onBack={vi.fn()} draftStore={store} captureApi={api} />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Revisar (20)" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Revisar (20)" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar conjunto de fotos" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("O servidor bloqueou o envio"),
    );
    expect(store.removed).toBe(false);
  });
});
