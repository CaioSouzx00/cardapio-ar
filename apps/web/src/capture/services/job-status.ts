import type { CaptureProcessingJobDto } from "@cardapio/contracts";

export function isActiveJobStatus(job: CaptureProcessingJobDto | null): boolean {
  return job !== null && (job.status === "queued" || job.status === "processing");
}

export function buildProcessingPollSignature(
  entries: ReadonlyArray<{ key: string; job: CaptureProcessingJobDto }>,
): string {
  return entries
    .map(
      ({ key, job }) =>
        `${key}:${job.id}:${job.status}:${job.currentStage ?? ""}:${job.progressPercent ?? ""}:${job.lastHeartbeatAt ?? ""}:${job.updatedAt}`,
    )
    .join("|");
}
