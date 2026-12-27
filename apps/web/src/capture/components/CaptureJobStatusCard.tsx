import type { CaptureProcessingJobDto, CaptureProcessingStatus } from "@cardapio/contracts";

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

export function CaptureJobStatusCard({
  job,
  onRefresh,
}: {
  job: CaptureProcessingJobDto | null;
  onRefresh?: () => void;
}) {
  if (!job) {
    return (
      <p className="job-status-meta">Aguardando registro de processamento em segundo plano.</p>
    );
  }

  const durationLabel = formatDuration(job.durationMs);
  const active = job.status === "queued" || job.status === "processing";

  return (
    <div className={`job-status-card status-${job.status}`} role="status" aria-live="polite">
      <div className="job-status-header">
        <span className={`job-status-badge status-${job.status}`}>{STATUS_LABELS[job.status]}</span>
        <span className="job-status-attempts">
          Tentativas: {job.attemptCount}/{job.maxAttempts}
        </span>
        {durationLabel && <span className="job-status-duration">Duração: {durationLabel}</span>}
      </div>

      {active && onRefresh && (
        <div className="job-status-actions">
          <button type="button" className="secondary" onClick={onRefresh}>
            Atualizar status
          </button>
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
