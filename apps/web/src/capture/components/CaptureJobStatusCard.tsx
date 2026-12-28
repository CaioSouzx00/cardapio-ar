import React, { Suspense } from "react";
import type { CaptureProcessingJobDto, CaptureProcessingStatus } from "@cardapio/contracts";

const ModelPreviewViewer = React.lazy(() =>
  import("../../shared/components/ModelPreviewViewer").then((module) => ({
    default: module.ModelPreviewViewer,
  })),
);

const STATUS_LABELS: Record<CaptureProcessingStatus, string> = {
  queued: "Na fila",
  processing: "Processando",
  succeeded: "Concluído",
  failed: "Falhou",
};

export function formatProcessingDuration(durationMs: number | null): string | null {
  if (durationMs === null) return null;
  if (durationMs < 1_000) return `${durationMs} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)} s`;
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1_000);
  return `${minutes} min ${seconds} s`;
}

export function formatProcessingTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("pt-BR");
}

function formatByteSize(byteSize: number): string {
  if (byteSize >= 1024 * 1024) {
    return `${(byteSize / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(byteSize / 1024))} KB`;
}

type CaptureJobStatusCardProps = {
  job: CaptureProcessingJobDto | null;
  onRefresh?: () => void;
  onReprocess?: () => void;
  onRetakeCapture?: () => void;
  reprocessing?: boolean;
  defaultViewerOpen?: boolean;
};

export function CaptureJobStatusCard({
  job,
  onRefresh,
  onReprocess,
  onRetakeCapture,
  reprocessing = false,
  defaultViewerOpen = false,
}: CaptureJobStatusCardProps) {
  const [viewerOpen, setViewerOpen] = React.useState(defaultViewerOpen);

  if (!job) {
    return (
      <p className="job-status-meta">Aguardando registro de processamento em segundo plano.</p>
    );
  }

  const durationLabel = formatProcessingDuration(job.durationMs);
  const queuedAtLabel = formatProcessingTimestamp(job.queuedAt);
  const startedAtLabel = formatProcessingTimestamp(job.startedAt);
  const finishedAtLabel = formatProcessingTimestamp(job.finishedAt);
  const active = job.status === "queued" || job.status === "processing";
  const artifact = job.modelArtifact;
  const hasRealPercent = job.status === "processing" && job.progressPercent !== null;

  return (
    <div
      className={`job-status-card status-${job.status}`}
      role="status"
      aria-live="polite"
      data-job-id={job.id}
    >
      <div className="job-status-header">
        <span className={`job-status-badge status-${job.status}`}>
          {job.statusLabel || STATUS_LABELS[job.status]}
        </span>
        <span className="job-status-attempts">
          Tentativas: {job.attemptCount}/{job.maxAttempts}
        </span>
        {durationLabel && <span className="job-status-duration">Duração: {durationLabel}</span>}
      </div>

      <p className="job-status-message">{job.statusMessage}</p>

      {active && (
        <div className="job-progress-box">
          {job.currentStageLabel && (
            <p className="job-status-meta">
              <strong>Etapa atual:</strong> {job.currentStageLabel}
            </p>
          )}
          {hasRealPercent ? (
            <div className="job-real-progress">
              <div className="job-real-progress-head">
                <span>Progresso reportado pelo worker</span>
                <strong>{job.progressPercent}%</strong>
              </div>
              <progress max={100} value={job.progressPercent ?? 0} />
            </div>
          ) : (
            <p className="job-status-meta">Sem percentual informado pelo worker nesta etapa.</p>
          )}
        </div>
      )}

      <dl className="job-timestamps">
        {queuedAtLabel && (
          <div>
            <dt>Na fila em</dt>
            <dd>{queuedAtLabel}</dd>
          </div>
        )}
        {startedAtLabel && (
          <div>
            <dt>Início</dt>
            <dd>{startedAtLabel}</dd>
          </div>
        )}
        {finishedAtLabel && (
          <div>
            <dt>Término</dt>
            <dd>{finishedAtLabel}</dd>
          </div>
        )}
      </dl>

      {job.status === "succeeded" && job.nextStepMessage && (
        <p className="job-status-next-step">{job.nextStepMessage}</p>
      )}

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
            <span>
              Gerado em: {formatProcessingTimestamp(artifact.createdAt) ?? artifact.createdAt}
            </span>
            <span>
              Validação: {artifact.validationStatus === "passed" ? "Aprovada" : "Reprovada"}
            </span>
          </div>
          <div className="model-badges">
            <span className="model-badge">
              {artifact.isCurrentlyPublished
                ? "Publicado no cardápio"
                : artifact.reviewStatus === "rejected"
                  ? "Rejeitado na revisão"
                  : artifact.eligibleForPublish
                    ? "Elegível para publicação"
                    : "Não elegível"}
            </span>
            {artifact.compression.meshoptApplied && <span className="model-badge">Meshopt</span>}
            {artifact.compression.ktx2Applied && <span className="model-badge">KTX2</span>}
            {artifact.qualityMetrics.qualityToleranceUsed && (
              <span className="model-badge">Tolerância +2 MB validada</span>
            )}
          </div>
          <div className="job-status-actions">
            <button type="button" onClick={() => setViewerOpen((open) => !open)}>
              {viewerOpen ? "Fechar revisão 3D" : "Revisar modelo 3D"}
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

      {job.status === "failed" && (
        <div className="job-failure-box">
          {job.failureReason && (
            <p className="job-status-error" role="alert">
              Motivo da falha: {job.failureReason}
            </p>
          )}
          {job.nextStepMessage && <p className="job-status-next-step">{job.nextStepMessage}</p>}
        </div>
      )}

      <div className="job-status-actions">
        {active && onRefresh && (
          <button type="button" className="secondary" onClick={onRefresh}>
            Atualizar status
          </button>
        )}
        {job.status === "succeeded" && onReprocess && (
          <button type="button" className="secondary" disabled={reprocessing} onClick={onReprocess}>
            {reprocessing ? "Solicitando…" : "Reprocessar"}
          </button>
        )}
        {job.status === "failed" && onReprocess && (
          <button
            type="button"
            className={job.nextAction === "retry_processing" ? undefined : "secondary"}
            disabled={reprocessing}
            onClick={onReprocess}
          >
            {reprocessing ? "Reenviando…" : "Tentar novamente"}
          </button>
        )}
        {job.status === "failed" && onRetakeCapture && (
          <button
            type="button"
            className={job.nextAction === "retake_capture" ? undefined : "secondary"}
            onClick={onRetakeCapture}
          >
            Refazer captura
          </button>
        )}
      </div>
    </div>
  );
}
