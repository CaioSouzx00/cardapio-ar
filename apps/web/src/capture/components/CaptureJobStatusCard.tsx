import React, { Suspense } from "react";
import type { CaptureProcessingJobDto, CaptureProcessingStatus } from "@cardapio/contracts";

const ModelPreviewViewer = React.lazy(() =>
  import("./ModelPreviewViewer").then((module) => ({ default: module.ModelPreviewViewer })),
);

const STATUS_LABELS: Record<CaptureProcessingStatus, string> = {
  queued: "Na fila",
  processing: "Processando",
  succeeded: "Concluído",
  failed: "Falhou",
};

function formatDuration(durationMs: number | null): string | null {
  if (durationMs === null) return null;
  if (durationMs < 1_000) return `${durationMs} ms`;
  return `${(durationMs / 1_000).toFixed(1)} s`;
}

function formatByteSize(byteSize: number): string {
  if (byteSize >= 1024 * 1024) {
    return `${(byteSize / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(byteSize / 1024))} KB`;
}

export function CaptureJobStatusCard({
  job,
  onRefresh,
  onReprocess,
}: {
  job: CaptureProcessingJobDto | null;
  onRefresh?: () => void;
  onReprocess?: () => void;
}) {
  const [viewerOpen, setViewerOpen] = React.useState(false);

  if (!job) {
    return (
      <p className="job-status-meta">Aguardando registro de processamento em segundo plano.</p>
    );
  }

  const durationLabel = formatDuration(job.durationMs);
  const active = job.status === "queued" || job.status === "processing";
  const artifact = job.modelArtifact;

  return (
    <div className={`job-status-card status-${job.status}`} role="status" aria-live="polite">
      <div className="job-status-header">
        <span className={`job-status-badge status-${job.status}`}>{STATUS_LABELS[job.status]}</span>
        <span className="job-status-attempts">
          Tentativas: {job.attemptCount}/{job.maxAttempts}
        </span>
        {durationLabel && <span className="job-status-duration">Duração: {durationLabel}</span>}
      </div>

      {artifact && (
        <div className="model-artifact-summary">
          <div className="model-artifact-metrics">
            <span>Tamanho: {formatByteSize(artifact.byteSize)}</span>
            <span>Polígonos: {artifact.triangleCount.toLocaleString("pt-BR")}</span>
            <span>
              Pipeline: v{artifact.pipelineVersion} ({artifact.engine})
            </span>
            <span>Versão: v{artifact.artifactVersion}</span>
            <span>
              Escala: {artifact.dimensions.widthMeters.toFixed(2)}×
              {artifact.dimensions.heightMeters.toFixed(2)}×
              {artifact.dimensions.depthMeters.toFixed(2)} m
            </span>
          </div>
          <div className="model-badges">
            <span className="model-badge">
              {artifact.eligibleForPublish ? "Elegível para publicação" : "Não elegível"}
            </span>
            {artifact.compression.meshoptApplied && <span className="model-badge">Meshopt</span>}
            {artifact.compression.ktx2Applied && <span className="model-badge">KTX2</span>}
            {artifact.qualityMetrics.qualityToleranceUsed && (
              <span className="model-badge">Tolerância +2 MB validada</span>
            )}
          </div>
          <div className="job-status-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setViewerOpen((open) => !open)}
            >
              {viewerOpen ? "Fechar prévia 3D" : "Visualizar modelo 3D"}
            </button>
            <a className="secondary button-link" href={artifact.downloadUrl} download>
              Baixar GLB
            </a>
          </div>
          {viewerOpen && (
            <Suspense fallback={<p className="job-status-meta">Carregando viewer 3D…</p>}>
              <ModelPreviewViewer downloadUrl={artifact.downloadUrl} />
            </Suspense>
          )}
        </div>
      )}

      {(active || (!active && onReprocess)) && (
        <div className="job-status-actions">
          {active && onRefresh && (
            <button type="button" className="secondary" onClick={onRefresh}>
              Atualizar status
            </button>
          )}
          {!active && onReprocess && (
            <button type="button" className="secondary" onClick={onReprocess}>
              Reprocessar
            </button>
          )}
        </div>
      )}

      {job.status === "failed" && job.failureReason && (
        <p className="job-status-error" role="alert">
          Motivo da falha: {job.failureReason}
        </p>
      )}
    </div>
  );
}
