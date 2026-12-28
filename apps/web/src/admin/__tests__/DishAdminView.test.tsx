import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DishDto, DishProcessingStatusDto } from "@cardapio/contracts";
import { makeProcessingJobDto } from "../../capture/__tests__/test-fixtures";
import { computePollDelayMs, useModeratePolling } from "../../capture/hooks/useModeratePolling";
import { DishAdminView } from "../DishAdminView";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeDish(id: string, name: string): DishDto {
  return {
    id,
    name,
    description: "Descrição do prato",
    priceCents: 4500,
    category: "prato_principal",
    coverImageUrl: null,
    active: true,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
  };
}

describe("DishAdminView processing status and moderate polling backoff", () => {
  it("distinguishes queued, processing, succeeded, and failed jobs with clear actions and no fake percentages", () => {
    const dishQueued = makeDish("33333333-3333-4333-8333-000000000001", "Prato na Fila");
    const dishProcessing = makeDish("33333333-3333-4333-8333-000000000002", "Prato Processando");
    const dishSucceeded = makeDish("33333333-3333-4333-8333-000000000003", "Prato Pronto");
    const dishFailed = makeDish("33333333-3333-4333-8333-000000000004", "Prato com Falha");

    const statuses: Record<string, DishProcessingStatusDto> = {
      [dishQueued.id]: {
        dishId: dishQueued.id,
        latestCaptureId: "55555555-5555-4555-8555-000000000001",
        captureStatus: "submitted",
        photoCount: 20,
        processingJob: makeProcessingJobDto({ dishId: dishQueued.id, status: "queued" }),
      },
      [dishProcessing.id]: {
        dishId: dishProcessing.id,
        latestCaptureId: "55555555-5555-4555-8555-000000000002",
        captureStatus: "submitted",
        photoCount: 20,
        processingJob: makeProcessingJobDto({
          dishId: dishProcessing.id,
          status: "processing",
          currentStage: "photogrammetry",
          progressPercent: null,
          startedAt: "2026-12-25T12:00:01.000Z",
        }),
      },
      [dishSucceeded.id]: {
        dishId: dishSucceeded.id,
        latestCaptureId: "55555555-5555-4555-8555-000000000003",
        captureStatus: "submitted",
        photoCount: 20,
        processingJob: makeProcessingJobDto({
          dishId: dishSucceeded.id,
          status: "succeeded",
          startedAt: "2026-12-25T12:00:01.000Z",
          finishedAt: "2026-12-25T12:00:11.000Z",
          durationMs: 10_000,
          modelArtifact: {
            id: "99999999-9999-4999-8999-000000000003",
            captureId: "55555555-5555-4555-8555-000000000003",
            dishId: dishSucceeded.id,
            jobId: "77777777-7777-4777-8777-000000000003",
            artifactVersion: 1,
            format: "glb",
            sha256Hex: "a".repeat(64),
            byteSize: 1_500_000,
            triangleCount: 12_000,
            vertexCount: 6_200,
            textureCount: 1,
            pipelineVersion: "1.0.0",
            engine: "colmap_openmvs",
            engineVersion: "3.11",
            toolVersions: { trimesh: "5.2.6" },
            dimensions: {
              widthMeters: 0.25,
              heightMeters: 0.08,
              depthMeters: 0.25,
              min: [-0.125, 0, -0.125],
              max: [0.125, 0.08, 0.125],
              centeredBaseAtOrigin: true,
            },
            compression: {
              ktx2Applied: false,
              ktx2Requested: true,
              ktx2Reason: "fallback",
              meshoptApplied: true,
              meshoptRequested: true,
              meshoptReason: "ok",
            },
            qualityMetrics: {
              byteSize: 1_500_000,
              targetMaxBytes: 10 * 1024 * 1024,
              hardMaxBytes: 12 * 1024 * 1024,
              withinTargetBudget: true,
              qualityToleranceUsed: false,
              qualityProofSummary: null,
              triangleCount: 12_000,
              originalTriangleCount: 40_000,
              vertexCount: 6_200,
              meshCount: 1,
              materialCount: 1,
              textureCount: 1,
              textureMaxResolutionPx: 1024,
              hasUvs: true,
              hasTextures: true,
              componentCountBeforeCleanup: 2,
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
            downloadUrl: "/api/admin/dishes/3/captures/3/model",
            createdAt: "2026-12-25T12:00:11.000Z",
          },
        }),
      },
      [dishFailed.id]: {
        dishId: dishFailed.id,
        latestCaptureId: "55555555-5555-4555-8555-000000000004",
        captureStatus: "submitted",
        photoCount: 20,
        processingJob: makeProcessingJobDto({
          dishId: dishFailed.id,
          status: "failed",
          failureCode: "photogrammetry_sparse_failed",
          startedAt: "2026-12-25T12:00:01.000Z",
          finishedAt: "2026-12-25T12:00:05.000Z",
          durationMs: 4_000,
        }),
      },
    };

    const onOpenCapture = vi.fn();
    const onReprocessDish = vi.fn();
    const onReviewModel = vi.fn();

    render(
      <DishAdminView
        userEmail="gestor@restaurante.test"
        dishes={[dishQueued, dishProcessing, dishSucceeded, dishFailed]}
        tables={[]}
        processingStatuses={statuses}
        tableName=""
        draft={{
          name: "",
          description: "",
          priceCents: 0,
          category: "prato_principal",
          coverImageUrl: null,
        }}
        editing={null}
        error=""
        busy={false}
        onChangeTableName={vi.fn()}
        onAddTable={vi.fn()}
        onToggleTableActive={vi.fn()}
        onRotateTable={vi.fn()}
        onChangeDraft={vi.fn()}
        onSaveDish={vi.fn()}
        onEditDish={vi.fn()}
        onCancelEdit={vi.fn()}
        onDeactivateDish={vi.fn()}
        onOpenCapture={onOpenCapture}
        onReprocessDish={onReprocessDish}
        onReviewModel={onReviewModel}
        onLogout={vi.fn()}
      />,
    );

    expect(screen.getByText("Na fila")).toBeTruthy();
    expect(screen.getByText("Processando")).toBeTruthy();
    expect(screen.getByText("Concluído")).toBeTruthy();
    expect(screen.getByText("Falhou")).toBeTruthy();

    // Processing stage shown without invented progressbar or fake percentage
    expect(screen.getByText(/Reconstrução 3D \(fotogrametria\)/)).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();

    // Succeeded dish offers Revisar modelo 3D
    fireEvent.click(screen.getByRole("button", { name: "Revisar modelo 3D" }));
    expect(onReviewModel).toHaveBeenCalledWith(dishSucceeded.id);

    // Failed dish explains reason, next step, and offers both retry and retake
    expect(screen.getByText(/Motivo da falha:/i)).toBeTruthy();
    expect(screen.getByText(/Próximo passo:/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(onReprocessDish).toHaveBeenCalledWith(
      dishFailed.id,
      "55555555-5555-4555-8555-000000000004",
    );

    fireEvent.click(screen.getByRole("button", { name: "Refazer captura" }));
    expect(onOpenCapture).toHaveBeenCalledWith(dishFailed.id);
  });

  it("applies progressive backoff and pauses polling while tab is hidden", async () => {
    expect(computePollDelayMs(0, 3_000, 15_000)).toBe(3_000);
    expect(computePollDelayMs(1, 3_000, 15_000)).toBe(5_010);
    expect(computePollDelayMs(2, 3_000, 15_000)).toBe(8_010);
    expect(computePollDelayMs(3, 3_000, 15_000)).toBe(12_000);
    expect(computePollDelayMs(4, 3_000, 15_000)).toBe(15_000);

    vi.useFakeTimers();
    const onPoll = vi.fn(async () => undefined);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });

    function PollingHarness() {
      useModeratePolling({
        enabled: true,
        signature: "job-1:queued",
        onPoll,
        baseIntervalMs: 1_000,
        maxIntervalMs: 5_000,
      });
      return null;
    }

    render(<PollingHarness />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(onPoll).toHaveBeenCalledTimes(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onPoll).toHaveBeenCalledTimes(1);

    // Unchanged signature increases next interval to 1670ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(onPoll).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(70);
    });
    expect(onPoll).toHaveBeenCalledTimes(2);

    // Hidden tab pauses polling completely
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(onPoll).toHaveBeenCalledTimes(2);

    // Becoming visible again triggers immediate refresh
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(onPoll).toHaveBeenCalledTimes(3);
  });
});
