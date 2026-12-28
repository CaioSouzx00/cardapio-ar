import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAPTURE_REQUIRED_SLOTS,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
} from "@cardapio/contracts";
import { CaptureApiError } from "../services/capture-client";
import { DishCaptureFlow } from "../DishCaptureFlow";
import type { LocalDraftPhoto } from "../services/draft-storage";
import {
  createFakeCaptureApi,
  makeDraftPhoto,
  makeProcessingJobDto,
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

  it("polls processing job status asynchronously after submit without fabricating percentages", async () => {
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
    let pollStep = 0;
    api.getCaptureProcessingJob = vi.fn(async (): Promise<CaptureProcessingJobDto> => {
      pollStep += 1;
      if (pollStep === 1) {
        return makeProcessingJobDto({
          status: "processing",
          currentStage: "photogrammetry",
          progressPercent: null,
          attemptCount: 1,
          startedAt: "2026-12-25T12:10:01.000Z",
          lastHeartbeatAt: "2026-12-25T12:10:02.000Z",
          updatedAt: "2026-12-25T12:10:02.000Z",
        });
      }
      if (pollStep === 2) {
        return makeProcessingJobDto({
          status: "processing",
          currentStage: "ingest",
          progressPercent: 75,
          progressUpdatedAt: "2026-12-25T12:10:02.500Z",
          attemptCount: 1,
          startedAt: "2026-12-25T12:10:01.000Z",
          lastHeartbeatAt: "2026-12-25T12:10:02.500Z",
          updatedAt: "2026-12-25T12:10:02.500Z",
        });
      }
      return makeProcessingJobDto({
        status: "succeeded",
        attemptCount: 1,
        startedAt: "2026-12-25T12:10:01.000Z",
        lastHeartbeatAt: "2026-12-25T12:10:03.000Z",
        finishedAt: "2026-12-25T12:10:03.000Z",
        durationMs: 2400,
        updatedAt: "2026-12-25T12:10:03.000Z",
      });
    });

    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={store}
        captureApi={api}
        jobPollIntervalMs={20}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Revisar (20)" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Revisar (20)" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar conjunto de fotos" }));

    await waitFor(() => expect(screen.getByText("Na fila")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("Processando")).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByText("Sem percentual informado pelo worker nesta etapa.")).toBeTruthy(),
    );
    await waitFor(() => expect(screen.getByText("75%")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("Concluído")).toBeTruthy());
    expect(screen.getByText("Duração: 2.4 s")).toBeTruthy();
    expect(screen.getByText("Início")).toBeTruthy();
    expect(screen.getByText("Término")).toBeTruthy();

    const callsAtCompletion = vi.mocked(api.getCaptureProcessingJob).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(vi.mocked(api.getCaptureProcessingJob).mock.calls.length).toBe(callsAtCompletion);
  });

  it("displays failed processing job status, clear next step, and retry/retake actions in history", async () => {
    const api = createFakeCaptureApi();
    api.listDishCaptures = vi.fn(
      async (): Promise<CaptureSessionDto[]> => [
        {
          id: "55555555-5555-4555-8555-000000000009",
          dishId: TEST_DISH.id,
          status: "submitted",
          protocolVersion: "v1",
          createdAt: "2026-12-25T12:00:00.000Z",
          updatedAt: "2026-12-25T12:10:00.000Z",
          submittedAt: "2026-12-25T12:10:00.000Z",
          photos: [],
          validation: {
            complete: true,
            totalCaptured: 20,
            minTotalPhotos: 20,
            maxTotalPhotos: 36,
            missingRequiredSlots: [],
            invalidResolutionSlots: [],
            exceedsMaxPhotos: false,
            groupProgress: {
              ring_low: { captured: 12, required: 12, missingSlots: [] },
              ring_high: { captured: 6, required: 6, missingSlots: [] },
              top: { captured: 2, required: 2, missingSlots: [] },
            },
          },
          processingJob: makeProcessingJobDto({
            id: "77777777-7777-4777-8777-000000000009",
            captureId: "55555555-5555-4555-8555-000000000009",
            status: "failed",
            attemptCount: 5,
            maxAttempts: 5,
            startedAt: "2026-12-25T12:10:01.000Z",
            lastHeartbeatAt: "2026-12-25T12:15:00.000Z",
            finishedAt: "2026-12-25T12:15:00.000Z",
            durationMs: 299000,
            failureCode: "processing_timeout",
            failureReason: "O processamento excedeu o tempo limite configurado.",
            updatedAt: "2026-12-25T12:15:00.000Z",
          }),
        },
      ],
    );

    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={new MemoryDraftStore()}
        captureApi={api}
      />,
    );

    await waitFor(() => expect(screen.getByText("Falhou")).toBeTruthy());
    expect(screen.getByText("Tentativas: 5/5")).toBeTruthy();
    expect(
      screen.getByText("Motivo da falha: O processamento excedeu o tempo limite configurado."),
    ).toBeTruthy();
    expect(screen.getByText(/Próximo passo:/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refazer captura" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(api.reprocessCapture).toHaveBeenCalledTimes(1));
  });

  it("renders model artifact metrics, eligibility, and model review action on success", async () => {
    const api = createFakeCaptureApi();
    api.listDishCaptures = vi.fn(
      async (): Promise<CaptureSessionDto[]> => [
        {
          id: "55555555-5555-4555-8555-000000000010",
          dishId: TEST_DISH.id,
          status: "submitted",
          protocolVersion: "v1",
          createdAt: "2026-12-25T12:00:00.000Z",
          updatedAt: "2026-12-25T12:10:00.000Z",
          submittedAt: "2026-12-25T12:10:00.000Z",
          photos: [],
          validation: {
            complete: true,
            totalCaptured: 20,
            minTotalPhotos: 20,
            maxTotalPhotos: 36,
            missingRequiredSlots: [],
            invalidResolutionSlots: [],
            exceedsMaxPhotos: false,
            groupProgress: {
              ring_low: { captured: 12, required: 12, missingSlots: [] },
              ring_high: { captured: 6, required: 6, missingSlots: [] },
              top: { captured: 2, required: 2, missingSlots: [] },
            },
          },
          processingJob: makeProcessingJobDto({
            id: "77777777-7777-4777-8777-000000000010",
            captureId: "55555555-5555-4555-8555-000000000010",
            status: "succeeded",
            attemptCount: 1,
            maxAttempts: 5,
            startedAt: "2026-12-25T12:10:01.000Z",
            lastHeartbeatAt: "2026-12-25T12:10:15.000Z",
            finishedAt: "2026-12-25T12:10:15.000Z",
            durationMs: 14_000,
            updatedAt: "2026-12-25T12:10:15.000Z",
            modelArtifact: {
              id: "99999999-9999-4999-8999-000000000010",
              captureId: "55555555-5555-4555-8555-000000000010",
              dishId: TEST_DISH.id,
              jobId: "77777777-7777-4777-8777-000000000010",
              artifactVersion: 2,
              format: "glb",
              sha256Hex: "a".repeat(64),
              byteSize: 2_500_000,
              triangleCount: 18_400,
              vertexCount: 9_600,
              textureCount: 1,
              pipelineVersion: "1.0.0",
              engine: "colmap_openmvs",
              engineVersion: "colmap-3.11",
              toolVersions: { trimesh: "5.2.6" },
              dimensions: {
                widthMeters: 0.28,
                heightMeters: 0.09,
                depthMeters: 0.28,
                min: [-0.14, 0, -0.14],
                max: [0.14, 0.09, 0.14],
                centeredBaseAtOrigin: true,
              },
              compression: {
                ktx2Applied: false,
                ktx2Requested: true,
                ktx2Reason: "ktx_cli_unavailable_fallback_png",
                meshoptApplied: true,
                meshoptRequested: true,
                meshoptReason: "meshopt_validated_with_decoder",
              },
              qualityMetrics: {
                byteSize: 2_500_000,
                targetMaxBytes: 10 * 1024 * 1024,
                hardMaxBytes: 12 * 1024 * 1024,
                withinTargetBudget: true,
                qualityToleranceUsed: false,
                qualityProofSummary: null,
                triangleCount: 18_400,
                originalTriangleCount: 64_000,
                vertexCount: 9_600,
                meshCount: 1,
                materialCount: 1,
                textureCount: 1,
                textureMaxResolutionPx: 1024,
                hasUvs: true,
                hasTextures: true,
                componentCountBeforeCleanup: 3,
                componentCountAfterCleanup: 1,
              },
              validationStatus: "passed",
              validationReport: {
                valid: true,
                validatorName: "gltf-validator",
                validatorVersion: "2.0.0",
                errorCount: 0,
                warningCount: 0,
                checks: {
                  glbHeaderValid: true,
                  jsonChunkValid: true,
                  viewerOpenable: true,
                  coherentScale: true,
                  coherentOrientation: true,
                  visibleTexture: true,
                  withinSizeBudget: true,
                },
                issues: [],
              },
              eligibleForPublish: true,
              publishedAt: null,
              downloadUrl: `/api/admin/dishes/${TEST_DISH.id}/captures/55555555-5555-4555-8555-000000000010/model`,
              createdAt: "2026-12-25T12:10:15.000Z",
            },
          }),
        },
      ],
    );

    render(
      <DishCaptureFlow
        dish={TEST_DISH}
        onBack={vi.fn()}
        draftStore={new MemoryDraftStore()}
        captureApi={api}
      />,
    );

    await waitFor(() => expect(screen.getByText("Elegível para publicação")).toBeTruthy());
    expect(screen.getByText(/Tamanho: 2\.38 MB/i)).toBeTruthy();
    expect(screen.getByText(/Pipeline: v1\.0\.0 \(colmap_openmvs\)/i)).toBeTruthy();
    expect(screen.getByText("Meshopt")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revisar modelo 3D" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reprocessar" }));
    await waitFor(() => expect(api.reprocessCapture).toHaveBeenCalledTimes(1));
  });
});
