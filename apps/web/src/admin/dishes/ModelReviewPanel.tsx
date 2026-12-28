import React, { Suspense } from "react";
import {
  rejectModelRequestSchema,
  type CaptureModelArtifactDto,
  type DishModelOverviewDto,
  type ModelAuditAction,
  type ModelRejectionNextAction,
  type ModelReviewStatus,
} from "@cardapio/contracts";
import { formatProcessingTimestamp } from "../../shared/format/processing-time";

const ModelPreviewViewer = React.lazy(() =>
  import("../../shared/components/ModelPreviewViewer").then((module) => ({
    default: module.ModelPreviewViewer,
  })),
);

const REVIEW_STATUS_LABELS: Record<ModelReviewStatus, string> = {
  pending_review: "Aguardando revisão do gestor",
  approved: "Aprovado pelo gestor",
  rejected: "Rejeitado na revisão",
  not_eligible: "Reprovado na validação técnica",
};

const AUDIT_ACTION_LABELS: Record<ModelAuditAction, string> = {
  published: "Publicado no cardápio",
  unpublished: "Despublicado do cardápio",
  rolled_back: "Rollback publicado",
  rejected: "Rejeitado na revisão",
};

const VALIDATION_CHECK_LABELS: ReadonlyArray<{
  key: keyof CaptureModelArtifactDto["validationReport"]["checks"];
  label: string;
}> = [
  { key: "glbHeaderValid", label: "Cabeçalho GLB válido" },
  { key: "jsonChunkValid", label: "Estrutura JSON glTF válida" },
  { key: "viewerOpenable", label: "Abertura validada no viewer" },
  { key: "coherentScale", label: "Escala coerente" },
  { key: "coherentOrientation", label: "Orientação e base coerentes" },
  { key: "visibleTexture", label: "Textura visível" },
  { key: "withinSizeBudget", label: "Dentro do limite de tamanho" },
];

const REJECTION_PRESETS = [
  "Artefatos visuais ou buracos na malha",
  "Escala incorreta para exibição no salão",
  "Textura ruim, borrada ou com reflexo",
];

function formatByteSize(byteSize: number): string {
  if (byteSize >= 1024 * 1024) {
    return `${(byteSize / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(byteSize / 1024))} KB`;
}

type ModelReviewPanelProps = {
  dishId: string;
  dishName: string;
  hasCoverImage?: boolean;
  overview: DishModelOverviewDto | null;
  loading: boolean;
  busy: boolean;
  fallbackArtifact?: CaptureModelArtifactDto | null;
  onPublish: (dishId: string, artifactId: string) => void;
  onUnpublish: (dishId: string) => void;
  onReject: (
    dishId: string,
    artifactId: string,
    reason: string,
    nextAction: ModelRejectionNextAction,
  ) => void;
  onOpenCapture: (dishId: string) => void;
};

export function ModelReviewPanel({
  dishId,
  dishName,
  hasCoverImage = true,
  overview,
  loading,
  busy,
  fallbackArtifact = null,
  onPublish,
  onUnpublish,
  onReject,
  onOpenCapture,
}: ModelReviewPanelProps) {
  const artifacts = React.useMemo(() => {
    if (overview && overview.artifacts.length > 0) return overview.artifacts;
    return fallbackArtifact ? [fallbackArtifact] : [];
  }, [overview, fallbackArtifact]);

  const [selectedArtifactId, setSelectedArtifactId] = React.useState<string | null>(
    () => artifacts[0]?.id ?? null,
  );
  const [rejectReason, setRejectReason] = React.useState("");
  const [rejectValidationError, setRejectValidationError] = React.useState("");

  React.useEffect(() => {
    if (artifacts.length === 0) {
      setSelectedArtifactId(null);
      return;
    }
    if (!selectedArtifactId || !artifacts.some((item) => item.id === selectedArtifactId)) {
      setSelectedArtifactId(artifacts[0]!.id);
    }
  }, [artifacts, selectedArtifactId]);

  const selectedArtifact =
    artifacts.find((item) => item.id === selectedArtifactId) ?? artifacts[0] ?? null;
  const auditLogs = overview?.auditLogs ?? [];

  if (loading && artifacts.length === 0) {
    return <p className="job-status-meta">Carregando versões e revisão do modelo 3D…</p>;
  }

  if (!selectedArtifact) {
    return (
      <div className="model-review-empty">
        <p className="job-status-meta">
          Nenhum GLB processado encontrado para este prato. Capture as fotos para gerar um modelo
          validado antes da publicação.
        </p>
        <button type="button" className="secondary" onClick={() => onOpenCapture(dishId)}>
          Capturar 3D
        </button>
      </div>
    );
  }

  const isValidated =
    selectedArtifact.eligibleForPublish && selectedArtifact.validationStatus === "passed";
  const isPublished =
    overview?.publishedArtifactId === selectedArtifact.id || selectedArtifact.isCurrentlyPublished;
  const hasDifferentPublishedVersion =
    overview?.publishedArtifactId !== null &&
    overview?.publishedArtifactId !== undefined &&
    overview.publishedArtifactId !== selectedArtifact.id;
  const isRollbackTarget =
    hasDifferentPublishedVersion &&
    overview?.publishedArtifactVersion !== null &&
    overview?.publishedArtifactVersion !== undefined &&
    selectedArtifact.artifactVersion < overview.publishedArtifactVersion;

  const createdAtLabel = formatProcessingTimestamp(selectedArtifact.createdAt) ?? "—";
  const publishedAtLabel = formatProcessingTimestamp(selectedArtifact.publishedAt);
  const reviewedAtLabel = formatProcessingTimestamp(selectedArtifact.reviewedAt);

  function submitReject(nextAction: ModelRejectionNextAction) {
    if (!selectedArtifact) return;
    const parsed = rejectModelRequestSchema.safeParse({
      reason: rejectReason,
      nextAction,
    });
    if (!parsed.success) {
      setRejectValidationError("Descreva o motivo da rejeição (entre 3 e 500 caracteres).");
      return;
    }
    setRejectValidationError("");
    setRejectReason("");
    onReject(dishId, selectedArtifact.id, parsed.data.reason, parsed.data.nextAction);
  }

  return (
    <section className="model-review-panel" aria-label={`Controle de qualidade 3D de ${dishName}`}>
      <div className="model-review-header">
        <div>
          <h4>Revisão de qualidade 3D · Versão v{selectedArtifact.artifactVersion}</h4>
          <p className="job-status-meta">
            Estado no cardápio:{" "}
            <strong>
              {overview?.publishedArtifactId
                ? `Publicado (versão v${overview.publishedArtifactVersion ?? "?"})`
                : "Não publicado (prato visível apenas em 2D)"}
            </strong>
          </p>
        </div>
        {overview?.publishedArtifactId && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => onUnpublish(dishId)}
          >
            Despublicar 3D do cardápio
          </button>
        )}
      </div>

      {artifacts.length > 1 && (
        <div className="model-version-switcher" role="group" aria-label="Versões do modelo 3D">
          {artifacts.map((artifact) => {
            const active = artifact.id === selectedArtifact.id;
            const live =
              overview?.publishedArtifactId === artifact.id || artifact.isCurrentlyPublished;
            return (
              <button
                key={artifact.id}
                type="button"
                className={active ? "version-chip active" : "version-chip secondary"}
                onClick={() => setSelectedArtifactId(artifact.id)}
              >
                v{artifact.artifactVersion}
                {live ? " · Publicada" : ""}
                {artifact.reviewStatus === "rejected" ? " · Rejeitada" : ""}
                {artifact.validationStatus === "failed" ? " · Inválida" : ""}
              </button>
            );
          })}
        </div>
      )}

      <dl className="model-metadata-grid">
        <div>
          <dt>Data da geração</dt>
          <dd>{createdAtLabel}</dd>
        </div>
        <div>
          <dt>Status da revisão</dt>
          <dd>
            {isPublished
              ? "Publicado no cardápio"
              : REVIEW_STATUS_LABELS[selectedArtifact.reviewStatus]}
          </dd>
        </div>
        <div>
          <dt>Tamanho do GLB</dt>
          <dd>{formatByteSize(selectedArtifact.byteSize)}</dd>
        </div>
        <div>
          <dt>Dimensões estimadas</dt>
          <dd>
            {selectedArtifact.dimensions.widthMeters.toFixed(2)}×
            {selectedArtifact.dimensions.heightMeters.toFixed(2)}×
            {selectedArtifact.dimensions.depthMeters.toFixed(2)} m
          </dd>
        </div>
        <div>
          <dt>Geometria e texturas</dt>
          <dd>
            {selectedArtifact.triangleCount.toLocaleString("pt-BR")} triângulos ·{" "}
            {selectedArtifact.textureCount} textura(s)
          </dd>
        </div>
        {publishedAtLabel && (
          <div>
            <dt>Publicado em</dt>
            <dd>{publishedAtLabel}</dd>
          </div>
        )}
      </dl>

      <div className={isValidated ? "model-validation-box passed" : "model-validation-box failed"}>
        <div className="model-validation-head">
          <strong>
            Validação técnica:{" "}
            {selectedArtifact.validationStatus === "passed" ? "Aprovada" : "Reprovada"}
          </strong>
          <span>
            {selectedArtifact.validationReport.validatorName} v
            {selectedArtifact.validationReport.validatorVersion} ·{" "}
            {selectedArtifact.validationReport.errorCount} erro(s),{" "}
            {selectedArtifact.validationReport.warningCount} aviso(s)
          </span>
        </div>
        <ul className="model-validation-checks">
          {VALIDATION_CHECK_LABELS.map((item) => {
            const passed = selectedArtifact.validationReport.checks[item.key];
            return (
              <li key={item.key} className={passed ? "check-ok" : "check-fail"}>
                <span aria-hidden="true">{passed ? "✓" : "✕"}</span> {item.label}
              </li>
            );
          })}
        </ul>
        {selectedArtifact.validationReport.issues.length > 0 && (
          <ul className="model-validation-issues" role="alert">
            {selectedArtifact.validationReport.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}
      </div>

      {selectedArtifact.reviewStatus === "rejected" && selectedArtifact.rejectionReason && (
        <div className="model-rejection-notice" role="status">
          <strong>
            Rejeitado{reviewedAtLabel ? ` em ${reviewedAtLabel}` : ""}
            {selectedArtifact.reviewedByEmail ? ` por ${selectedArtifact.reviewedByEmail}` : ""}:
          </strong>{" "}
          {selectedArtifact.rejectionReason}
          {selectedArtifact.requestedNextAction === "new_capture" && (
            <div className="job-status-actions">
              <button type="button" onClick={() => onOpenCapture(dishId)}>
                Iniciar nova captura guiada
              </button>
            </div>
          )}
        </div>
      )}

      {selectedArtifact.validationStatus === "passed" ? (
        <Suspense fallback={<p className="job-status-meta">Carregando viewer 3D…</p>}>
          <ModelPreviewViewer
            downloadUrl={selectedArtifact.downloadUrl}
            dishLabel={`Modelo 3D de ${dishName} (v${selectedArtifact.artifactVersion})`}
          />
        </Suspense>
      ) : (
        <p className="job-status-error" role="alert">
          Publicação bloqueada: não existe GLB aprovado na validação técnica para esta versão.
        </p>
      )}

      {!hasCoverImage && (
        <p className="job-status-error" role="status">
          Foto de capa obrigatória para publicação 3D: cadastre uma URL HTTPS válida no prato antes
          de publicar no cardápio.
        </p>
      )}

      <div className="model-review-actions">
        <button
          type="button"
          disabled={busy || !isValidated || isPublished}
          onClick={() => onPublish(dishId, selectedArtifact.id)}
        >
          {isPublished
            ? `Versão v${selectedArtifact.artifactVersion} publicada`
            : isRollbackTarget
              ? `Restaurar e publicar v${selectedArtifact.artifactVersion}`
              : `Aprovar e publicar v${selectedArtifact.artifactVersion}`}
        </button>
        {selectedArtifact.validationStatus === "passed" && (
          <a
            className="secondary button-link"
            href={selectedArtifact.downloadUrl}
            download={`prato-${dishId}-v${selectedArtifact.artifactVersion}.glb`}
          >
            Baixar GLB
          </a>
        )}
      </div>

      <div className="model-reject-box">
        <h5>Rejeitar modelo e solicitar correção</h5>
        <div className="model-reject-presets">
          {REJECTION_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setRejectReason(preset);
                setRejectValidationError("");
              }}
            >
              {preset}
            </button>
          ))}
        </div>
        <label htmlFor={`reject-reason-${dishId}`}>Motivo da rejeição</label>
        <textarea
          id={`reject-reason-${dishId}`}
          rows={2}
          maxLength={500}
          placeholder="Ex.: textura borrada na lateral ou escala maior que o prato real"
          value={rejectReason}
          onChange={(event) => {
            setRejectReason(event.target.value);
            if (rejectValidationError) setRejectValidationError("");
          }}
        />
        {rejectValidationError && (
          <p className="job-status-error" role="alert">
            {rejectValidationError}
          </p>
        )}
        {!hasCoverImage && (
          <p className="job-status-error" role="status">
            Foto de capa obrigatória para publicação 3D: cadastre uma URL HTTPS válida no prato
            antes de publicar no cardápio.
          </p>
        )}

        <div className="model-review-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => submitReject("reprocess")}
          >
            Rejeitar e solicitar reprocessamento
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => submitReject("new_capture")}
          >
            Rejeitar e solicitar nova captura
          </button>
        </div>
      </div>

      {auditLogs.length > 0 && (
        <div className="model-audit-history">
          <h5>Histórico de publicação e revisão</h5>
          <ul>
            {auditLogs.map((entry) => (
              <li key={entry.id}>
                <strong>{AUDIT_ACTION_LABELS[entry.action]}</strong> (v{entry.artifactVersion}
                {entry.previousArtifactVersion ? ` ← v${entry.previousArtifactVersion}` : ""}) ·{" "}
                {entry.actorEmail} · {formatProcessingTimestamp(entry.createdAt) ?? entry.createdAt}
                {entry.reason ? ` — ${entry.reason}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
