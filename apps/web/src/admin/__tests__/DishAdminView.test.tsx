import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DishDto, DishProcessingStatusDto } from "@cardapio/contracts";
import {
  makeDishModelOverviewDto,
  makeModelArtifactDto,
  makeProcessingJobDto,
} from "../../capture/__tests__/test-fixtures";
import { computePollDelayMs, useModeratePolling } from "../../shared/hooks/useModeratePolling";
import { DishAdminView } from "../dishes/DishAdminView";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeDish(id: string, name: string, overrides: Partial<DishDto> = {}): DishDto {
  return {
    id,
    name,
    description: "Descrição do prato",
    priceCents: 4500,
    category: "prato_principal",
    coverImageUrl: null,
    active: true,
    publishedModelArtifactId: null,
    publishedModelVersion: null,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    ...overrides,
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
          modelArtifact: makeModelArtifactDto({
            id: "99999999-9999-4999-8999-000000000003",
            captureId: "55555555-5555-4555-8555-000000000003",
            dishId: dishSucceeded.id,
            jobId: "77777777-7777-4777-8777-000000000003",
            byteSize: 1_500_000,
            triangleCount: 12_000,
          }),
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
    expect(
      screen
        .getByRole("link", { name: /Baixar uso do cardápio \(30 dias, CSV\)/ })
        .getAttribute("href"),
    ).toMatch(
      /^\/api\/admin\/analytics\/public-menu\.csv\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/,
    );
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

  it("renders QA review panel with metadata, validation checks, preview controls, publish/rollback, and rejection", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([103, 108, 84, 70]), { status: 200 }),
    );

    const dish = makeDish("33333333-3333-4333-8333-000000000010", "Picanha na Brasa", {
      publishedModelArtifactId: "99999999-9999-4999-8999-000000000012",
      publishedModelVersion: 2,
    });

    const v1 = makeModelArtifactDto({
      id: "99999999-9999-4999-8999-000000000011",
      dishId: dish.id,
      artifactVersion: 1,
      byteSize: 1_800_000,
      reviewStatus: "approved",
      publishedAt: "2026-12-26T10:00:00.000Z",
    });
    const v2 = makeModelArtifactDto({
      id: "99999999-9999-4999-8999-000000000012",
      dishId: dish.id,
      artifactVersion: 2,
      byteSize: 2_500_000,
      reviewStatus: "approved",
      isCurrentlyPublished: true,
      publishedAt: "2026-12-26T11:00:00.000Z",
    });
    const v3Invalid = makeModelArtifactDto({
      id: "99999999-9999-4999-8999-000000000013",
      dishId: dish.id,
      artifactVersion: 3,
      byteSize: 14_000_000,
      validationStatus: "failed",
      eligibleForPublish: false,
      reviewStatus: "not_eligible",
      validationReport: {
        valid: false,
        validatorName: "gltf-validator",
        validatorVersion: "2.0.0",
        errorCount: 1,
        warningCount: 0,
        checks: {
          glbHeaderValid: true,
          jsonChunkValid: true,
          viewerOpenable: true,
          coherentScale: false,
          coherentOrientation: true,
          visibleTexture: true,
          withinSizeBudget: false,
        },
        issues: ["Modelo excedeu orçamento máximo de tamanho"],
      },
    });

    const overview = makeDishModelOverviewDto({
      dishId: dish.id,
      publishedArtifactId: v2.id,
      publishedArtifactVersion: 2,
      artifacts: [v3Invalid, v2, v1],
      auditLogs: [
        {
          id: "aaaaaaaa-0000-4000-8000-000000000001",
          dishId: dish.id,
          artifactId: v2.id,
          artifactVersion: 2,
          previousArtifactId: v1.id,
          previousArtifactVersion: 1,
          action: "published",
          actorUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
          actorEmail: "gestor@restaurante.test",
          reason: null,
          createdAt: "2026-12-26T11:00:00.000Z",
        },
      ],
    });

    const onPublishModel = vi.fn();
    const onUnpublishModel = vi.fn();
    const onRejectModel = vi.fn();

    render(
      <DishAdminView
        userEmail="gestor@restaurante.test"
        dishes={[dish]}
        tables={[]}
        modelOverviews={{ [dish.id]: overview }}
        reviewingDishId={dish.id}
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
        onOpenCapture={vi.fn()}
        onReviewModel={vi.fn()}
        onPublishModel={onPublishModel}
        onUnpublishModel={onUnpublishModel}
        onRejectModel={onRejectModel}
        onLogout={vi.fn()}
      />,
    );

    // Dish shows published badge
    expect(screen.getByText("3D publicado (v2)")).toBeTruthy();

    // v3Invalid is selected first: blocked from publishing, shows validation issues and metadata
    expect(screen.getByText("13.35 MB")).toBeTruthy();
    expect(screen.getByText("Modelo excedeu orçamento máximo de tamanho")).toBeTruthy();
    const blockedButton = screen.getByRole("button", {
      name: "Aprovar e publicar v3",
    }) as HTMLButtonElement;
    expect(blockedButton.disabled).toBe(true);
    expect(
      screen.getByText(/Publicação bloqueada: não existe GLB aprovado na validação técnica/i),
    ).toBeTruthy();

    // Switch to v2 (currently published): mounts 3D viewer toolbar with rotation & zoom controls
    fireEvent.click(screen.getByRole("button", { name: /v2 · Publicada/i }));
    await waitFor(() =>
      expect(screen.getByRole("toolbar", { name: "Controles de rotação e zoom" })).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Girar esquerda" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Girar direita" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aproximar (+)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Afastar (-)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resetar vista" })).toBeTruthy();

    // Unpublish works
    fireEvent.click(screen.getByRole("button", { name: "Despublicar 3D do cardápio" }));
    expect(onUnpublishModel).toHaveBeenCalledWith(dish.id);

    // Switch to v1: shows rollback label and triggers publish with v1.id
    fireEvent.click(screen.getByRole("button", { name: /^v1$/i }));
    fireEvent.click(screen.getByRole("button", { name: "Restaurar e publicar v1" }));
    expect(onPublishModel).toHaveBeenCalledWith(dish.id, v1.id);

    // Reject validates empty reason and submits both reprocess and new_capture
    fireEvent.click(screen.getByRole("button", { name: "Rejeitar e solicitar reprocessamento" }));
    expect(screen.getByText(/Descreva o motivo da rejeição/i)).toBeTruthy();
    expect(onRejectModel).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Motivo da rejeição"), {
      target: { value: "Textura borrada na borda" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rejeitar e solicitar nova captura" }));
    expect(onRejectModel).toHaveBeenCalledWith(
      dish.id,
      v1.id,
      "Textura borrada na borda",
      "new_capture",
    );

    // Audit log is rendered
    const auditHeading = screen.getByText(/Histórico de publicação e revisão/i);
    expect(auditHeading).toBeTruthy();
    expect(auditHeading.parentElement?.textContent).toContain("gestor@restaurante.test");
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
