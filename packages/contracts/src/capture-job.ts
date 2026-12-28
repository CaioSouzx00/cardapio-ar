import { z } from "zod";
import { CAPTURE_PROTOCOL_VERSION } from "./capture-protocol.js";
import { captureModelArtifactDtoSchema } from "./model-artifact.js";

export const CAPTURE_PROCESSING_QUEUE_NAME = "capture-processing" as const;
export const CAPTURE_OUTBOX_EVENT_TYPE = "capture.processing.requested" as const;
export const CAPTURE_JOB_DEFAULT_MAX_ATTEMPTS = 5;
export const CAPTURE_OUTBOX_DEFAULT_MAX_ATTEMPTS = 10;

export const captureProcessingStatuses = ["queued", "processing", "succeeded", "failed"] as const;
export type CaptureProcessingStatus = (typeof captureProcessingStatuses)[number];
export const captureProcessingStatusSchema = z.enum(captureProcessingStatuses);

export const CAPTURE_JOB_ALLOWED_TRANSITIONS: Record<
  CaptureProcessingStatus,
  readonly CaptureProcessingStatus[]
> = {
  queued: ["processing", "failed"],
  processing: ["queued", "succeeded", "failed"],
  succeeded: ["queued"],
  failed: ["queued"],
};

export function canTransitionCaptureJobStatus(
  from: CaptureProcessingStatus,
  to: CaptureProcessingStatus,
  options?: { allowStaleReclaim?: boolean },
): boolean {
  if (from === "processing" && to === "processing") {
    return Boolean(options?.allowStaleReclaim);
  }
  return CAPTURE_JOB_ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidCaptureJobTransition(
  from: CaptureProcessingStatus,
  to: CaptureProcessingStatus,
  options?: { allowStaleReclaim?: boolean },
): void {
  if (!canTransitionCaptureJobStatus(from, to, options)) {
    throw new Error(`Invalid capture job transition: ${from} -> ${to}`);
  }
}

export const captureProcessingStages = [
  "photo_validation",
  "ingest",
  "photogrammetry",
  "mesh_optimize",
  "compress_export",
  "validate",
  "store",
] as const;
export type CaptureProcessingStage = (typeof captureProcessingStages)[number];
export const captureProcessingStageSchema = z.enum(captureProcessingStages);

export const CAPTURE_STAGE_LABELS: Record<CaptureProcessingStage, string> = {
  photo_validation: "Verificação de integridade das fotos",
  ingest: "Preparação e verificação das fotos",
  photogrammetry: "Reconstrução 3D (fotogrametria)",
  mesh_optimize: "Limpeza e otimização da malha",
  compress_export: "Compactação e exportação GLB",
  validate: "Validação técnica do modelo",
  store: "Gravação do artefato versionado",
};

export function getCaptureStageLabel(stage: CaptureProcessingStage | null): string | null {
  return stage ? CAPTURE_STAGE_LABELS[stage] : null;
}

export const captureJobNextActions = [
  "none",
  "wait",
  "review_model",
  "retry_processing",
  "retake_capture",
] as const;
export type CaptureJobNextAction = (typeof captureJobNextActions)[number];
export const captureJobNextActionSchema = z.enum(captureJobNextActions);

export const CAPTURE_JOB_STATUS_INFO: Record<
  CaptureProcessingStatus,
  { label: string; message: string; defaultNextAction: CaptureJobNextAction }
> = {
  queued: {
    label: "Na fila",
    message: "Captura recebida e aguardando um worker disponível para iniciar o processamento.",
    defaultNextAction: "wait",
  },
  processing: {
    label: "Processando",
    message:
      "Processamento do modelo 3D em andamento em segundo plano. A tela atualiza automaticamente.",
    defaultNextAction: "wait",
  },
  succeeded: {
    label: "Concluído",
    message: "Modelo 3D processado com sucesso. Revise o resultado antes de prosseguir.",
    defaultNextAction: "review_model",
  },
  failed: {
    label: "Falhou",
    message: "Não foi possível concluir o processamento desta captura.",
    defaultNextAction: "retry_processing",
  },
};

type FailureCatalogEntry = {
  reason: string;
  recommendedAction: "retry_processing" | "retake_capture";
  nextStepMessage: string;
};

const RETAKE_NEXT_STEP =
  "Próximo passo: refaça a captura com luz uniforme, fundo simples e cobertura completa ao redor do prato.";
const RETRY_NEXT_STEP =
  'Próximo passo: clique em "Tentar novamente" para reprocessar as fotos enviadas. Se o erro persistir, refaça a captura.';

const FAILURE_CATALOG: Record<string, FailureCatalogEntry> = {
  capture_incomplete: {
    reason: "As fotos enviadas não completam todas as voltas e ângulos obrigatórios do protocolo.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  missing_capture_photo: {
    reason: "Uma ou mais fotos desta captura não estão mais disponíveis para processamento.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photo_size_mismatch: {
    reason: "Uma ou mais fotos enviadas apresentaram divergência de integridade após o envio.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photo_checksum_mismatch: {
    reason: "Uma ou mais fotos enviadas apresentaram divergência de integridade após o envio.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  invalid_image: {
    reason: "Uma ou mais fotos enviadas estão corrompidas ou em formato incompatível.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  insufficient_resolution: {
    reason: "Uma ou mais fotos estão abaixo da resolução mínima exigida pelo protocolo.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photogrammetry_sparse_failed: {
    reason:
      "Não foi possível alinhar as fotos para reconstrução 3D (baixa sobreposição, desfoque ou reflexo).",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photogrammetry_dense_failed: {
    reason: "Não foi possível reconstruir a geometria do prato a partir das fotos enviadas.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photogrammetry_insufficient_features: {
    reason: "As fotos não forneceram pontos de referência suficientes para reconstrução 3D.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  insufficient_overlap: {
    reason: "A sobreposição entre as fotos ao redor do prato foi insuficiente.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  photogrammetry_failed: {
    reason: "Não foi possível gerar o modelo 3D a partir das fotos enviadas.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  glb_validation_failed: {
    reason: "O modelo gerado foi reprovado na validação técnica de qualidade 3D.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  model_size_budget_exceeded: {
    reason: "O modelo gerado excedeu o limite máximo de tamanho para carregamento móvel.",
    recommendedAction: "retake_capture",
    nextStepMessage: RETAKE_NEXT_STEP,
  },
  processing_timeout: {
    reason: "O processamento excedeu o tempo limite configurado.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  oom_killed: {
    reason: "O processamento atingiu o limite de memória do servidor.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  resource_limit_exceeded: {
    reason: "O processamento atingiu o limite de recursos disponível no servidor.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  queue_publish_exhausted: {
    reason: "Não foi possível encaminhar a captura para a fila de processamento.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  photogrammetry_engine_unavailable: {
    reason: "O motor de reconstrução 3D não está disponível no momento.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  python_worker_spawn_failed: {
    reason: "O serviço interno de reconstrução 3D não pôde ser iniciado.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  python_worker_crashed: {
    reason: "O processamento em segundo plano foi interrompido de forma inesperada.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  python_worker_invalid_output: {
    reason: "O serviço de processamento retornou um resultado inválido.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  processing_aborted: {
    reason: "O processamento foi interrompido antes da conclusão.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  artifact_missing: {
    reason: "O arquivo do modelo gerado não foi localizado após o processamento.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  artifact_integrity_mismatch: {
    reason: "A verificação de integridade do modelo gerado falhou.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  invalid_job_payload: {
    reason: "Os parâmetros internos do processamento são inválidos.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  invalid_artifact_key: {
    reason: "Falha interna ao preparar o armazenamento do modelo.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  unexpected_worker_error: {
    reason: "Ocorreu um erro inesperado durante o processamento da captura.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
  processing_error: {
    reason: "Ocorreu uma falha durante o processamento da captura.",
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  },
};

const INTERNAL_FAILURE_MARKERS =
  /(\[path\]|Traceback\s*\(|^\s*at\s+\S+\s*\(|(?:Error|TypeError|ReferenceError|SyntaxError):|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ENOENT|SQLSTATE|postgresql?:\/\/|redis:\/\/|https?:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b|[A-Za-z]:\\|\/(?:[\w.-]+\/)+|\b[\w.-]+\.(?:ts|js|mjs|cjs|py):\d+)/i;

export function sanitizePublicFailureReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (!normalized) return null;
  if (INTERNAL_FAILURE_MARKERS.test(normalized)) {
    return "Ocorreu uma falha interna durante o processamento da captura.";
  }
  return normalized.slice(0, 240);
}

export function describeCaptureJobFailure(
  failureCode: string | null,
  failureReason: string | null,
): {
  reason: string;
  recommendedAction: "retry_processing" | "retake_capture";
  nextStepMessage: string;
} {
  if (failureCode && failureCode in FAILURE_CATALOG) {
    const entry = FAILURE_CATALOG[failureCode]!;
    return {
      reason: entry.reason,
      recommendedAction: entry.recommendedAction,
      nextStepMessage: entry.nextStepMessage,
    };
  }
  const safeReason =
    sanitizePublicFailureReason(failureReason) ??
    "Não foi possível concluir o processamento da captura.";
  return {
    reason: safeReason,
    recommendedAction: "retry_processing",
    nextStepMessage: RETRY_NEXT_STEP,
  };
}

export function describeCaptureJobPresentation(input: {
  status: CaptureProcessingStatus;
  failureCode: string | null;
  failureReason: string | null;
  currentStage: CaptureProcessingStage | null;
  hasModelArtifact: boolean;
}): {
  statusLabel: string;
  statusMessage: string;
  nextAction: CaptureJobNextAction;
  nextStepMessage: string | null;
  currentStageLabel: string | null;
  failureReason: string | null;
} {
  const statusInfo = CAPTURE_JOB_STATUS_INFO[input.status];
  const currentStageLabel =
    input.status === "processing" ? getCaptureStageLabel(input.currentStage) : null;

  if (input.status === "failed") {
    const failure = describeCaptureJobFailure(input.failureCode, input.failureReason);
    return {
      statusLabel: statusInfo.label,
      statusMessage: statusInfo.message,
      nextAction: failure.recommendedAction,
      nextStepMessage: failure.nextStepMessage,
      currentStageLabel: null,
      failureReason: failure.reason,
    };
  }

  if (input.status === "succeeded") {
    return {
      statusLabel: statusInfo.label,
      statusMessage: input.hasModelArtifact
        ? statusInfo.message
        : "Captura verificada e processamento concluído com sucesso.",
      nextAction: input.hasModelArtifact ? "review_model" : "none",
      nextStepMessage: input.hasModelArtifact
        ? "Próximo passo: abra a prévia 3D para revisar escala, textura e qualidade do modelo."
        : null,
      currentStageLabel: null,
      failureReason: null,
    };
  }

  if (input.status === "processing") {
    return {
      statusLabel: statusInfo.label,
      statusMessage: statusInfo.message,
      nextAction: "wait",
      nextStepMessage: null,
      currentStageLabel,
      failureReason: null,
    };
  }

  return {
    statusLabel: statusInfo.label,
    statusMessage: statusInfo.message,
    nextAction: "wait",
    nextStepMessage: null,
    currentStageLabel: null,
    failureReason: null,
  };
}

export const captureProcessingJobPayloadSchema = z
  .object({
    jobId: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    restaurantId: z.string().uuid(),
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION),
  })
  .strict();

export type CaptureProcessingJobPayload = z.infer<typeof captureProcessingJobPayloadSchema>;

export const captureProcessingJobDtoSchema = z
  .object({
    id: z.string().uuid(),
    captureId: z.string().uuid(),
    dishId: z.string().uuid(),
    status: captureProcessingStatusSchema,
    statusLabel: z.string().min(1).max(64),
    statusMessage: z.string().min(1).max(300),
    nextAction: captureJobNextActionSchema,
    nextStepMessage: z.string().min(1).max(300).nullable(),
    currentStage: captureProcessingStageSchema.nullable(),
    currentStageLabel: z.string().min(1).max(120).nullable(),
    progressPercent: z.number().int().min(0).max(100).nullable(),
    progressUpdatedAt: z.string().datetime().nullable(),
    attemptCount: z.number().int().min(0),
    maxAttempts: z.number().int().min(1),
    queuedAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    lastHeartbeatAt: z.string().datetime().nullable(),
    finishedAt: z.string().datetime().nullable(),
    durationMs: z.number().int().min(0).nullable(),
    failureCode: z.string().nullable(),
    failureReason: z.string().nullable(),
    updatedAt: z.string().datetime(),
    modelArtifact: captureModelArtifactDtoSchema.nullable().default(null),
  })
  .strict();

export type CaptureProcessingJobDto = z.infer<typeof captureProcessingJobDtoSchema>;
