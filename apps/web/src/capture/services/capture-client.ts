import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import {
  capturePhotoMetadataSchema,
  rejectModelRequestSchema,
  type CapturePhotoMetadataInput,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
  type CaptureValidationResult,
  type DishModelOverviewDto,
  type DishProcessingStatusDto,
  type RejectModelRequest,
} from "@cardapio/contracts";

const rpc = hc<ApiType>("/api", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, { ...init, credentials: "same-origin" }),
});

export class CaptureApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly validation?: CaptureValidationResult,
  ) {
    super(message);
    this.name = "CaptureApiError";
  }
}

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized: "Sua sessão expirou. Faça login novamente para continuar.",
  session_expired: "Sua sessão expirou. Faça login novamente para continuar.",
  dish_not_found: "Prato ou sessão de captura não encontrados.",
  capture_not_found: "Prato ou sessão de captura não encontrados.",
  capture_locked: "Esta captura já foi enviada e não pode mais ser alterada.",
  capture_not_submitted: "A captura precisa estar enviada antes de ser reprocessada.",
  processing_in_progress: "Já existe um processamento em andamento para esta captura.",
  capture_incomplete:
    "O servidor bloqueou o envio porque o conjunto de fotos ainda está incompleto.",
  insufficient_resolution: "Uma das fotos está abaixo da resolução mínima exigida pelo protocolo.",
  invalid_image: "Arquivo de imagem inválido ou corrompido.",
  photo_too_large: "A foto excede o limite de 15 MB.",
  slot_limit_exceeded: "Limite máximo de fotos por captura atingido.",
  dish_or_model_not_found: "Prato ou modelo 3D não encontrados.",
  model_not_validated:
    "Publicação bloqueada: apenas modelos GLB aprovados na validação técnica podem ser publicados.",
};

async function requestCaptureJson<T>(request: Promise<Response>): Promise<T> {
  const response = await request;
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
      validation?: CaptureValidationResult;
    };
    const code = body.error ?? `http_${response.status}`;
    const message =
      ERROR_MESSAGES[code] ?? "Não foi possível concluir a comunicação com o servidor.";
    throw new CaptureApiError(code, message, body.validation);
  }
  return (await response.json()) as T;
}

export function listDishCaptures(dishId: string): Promise<CaptureSessionDto[]> {
  return requestCaptureJson(rpc.admin.dishes[":id"].captures.$get({ param: { id: dishId } }));
}

export function createOrResumeServerCapture(dishId: string): Promise<CaptureSessionDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].captures.$post(
      { param: { id: dishId } },
      {
        init: {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ protocolVersion: "v1" }),
        },
      },
    ),
  );
}

export function uploadCapturePhotoSlot(input: {
  dishId: string;
  captureId: string;
  slotKey: string;
  blob: Blob;
  metadata: CapturePhotoMetadataInput;
}): Promise<CaptureSessionDto> {
  const parsedMetadata = capturePhotoMetadataSchema.safeParse(input.metadata);
  if (!parsedMetadata.success) {
    return Promise.reject(new CaptureApiError("invalid_metadata", "Metadados da foto inválidos."));
  }

  const formData = new FormData();
  const extension =
    input.blob.type === "image/png" ? "png" : input.blob.type === "image/webp" ? "webp" : "jpg";
  formData.append("file", input.blob, `${input.slotKey}.${extension}`);
  formData.append("metadata", JSON.stringify(parsedMetadata.data));

  return requestCaptureJson(
    fetch(
      `/api/admin/dishes/${encodeURIComponent(input.dishId)}/captures/${encodeURIComponent(input.captureId)}/photos/${encodeURIComponent(input.slotKey)}`,
      {
        method: "PUT",
        credentials: "same-origin",
        body: formData,
      },
    ),
  );
}

export function deleteCapturePhotoSlot(
  dishId: string,
  captureId: string,
  slotKey: string,
): Promise<CaptureSessionDto> {
  return requestCaptureJson(
    fetch(
      `/api/admin/dishes/${encodeURIComponent(dishId)}/captures/${encodeURIComponent(captureId)}/photos/${encodeURIComponent(slotKey)}`,
      {
        method: "DELETE",
        credentials: "same-origin",
      },
    ),
  );
}

export function getCaptureProcessingJob(
  dishId: string,
  captureId: string,
): Promise<CaptureProcessingJobDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].captures[":captureId"].job.$get({
      param: { id: dishId, captureId },
    }),
  );
}

export function listDishProcessingStatuses(): Promise<DishProcessingStatusDto[]> {
  return requestCaptureJson(rpc.admin.dishes["processing-status"].$get());
}

export function getDishProcessingStatus(dishId: string): Promise<DishProcessingStatusDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"]["processing-status"].$get({
      param: { id: dishId },
    }),
  );
}

export function reprocessCapture(dishId: string, captureId: string): Promise<CaptureSessionDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].captures[":captureId"].reprocess.$post({
      param: { id: dishId, captureId },
    }),
  );
}

export function getDishModels(dishId: string): Promise<DishModelOverviewDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].models.$get({
      param: { id: dishId },
    }),
  );
}

export function publishDishModel(
  dishId: string,
  artifactId: string,
): Promise<DishModelOverviewDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].models[":artifactId"].publish.$post({
      param: { id: dishId, artifactId },
    }),
  );
}

export function unpublishDishModel(dishId: string): Promise<DishModelOverviewDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].models.unpublish.$post({
      param: { id: dishId },
    }),
  );
}

export function rejectDishModel(
  dishId: string,
  artifactId: string,
  input: RejectModelRequest,
): Promise<DishModelOverviewDto> {
  const parsed = rejectModelRequestSchema.safeParse(input);
  if (!parsed.success) {
    return Promise.reject(
      new CaptureApiError(
        "invalid_request",
        "Informe o motivo da rejeição (mínimo de 3 caracteres).",
      ),
    );
  }
  return requestCaptureJson(
    rpc.admin.dishes[":id"].models[":artifactId"].reject.$post(
      {
        param: { id: dishId, artifactId },
      },
      {
        init: {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        },
      },
    ),
  );
}

export type CaptureClientApi = {
  listDishCaptures: typeof listDishCaptures;
  listDishProcessingStatuses: typeof listDishProcessingStatuses;
  getDishProcessingStatus: typeof getDishProcessingStatus;
  createOrResumeServerCapture: typeof createOrResumeServerCapture;
  uploadCapturePhotoSlot: typeof uploadCapturePhotoSlot;
  deleteCapturePhotoSlot: typeof deleteCapturePhotoSlot;
  submitServerCapture: typeof submitServerCapture;
  getCaptureProcessingJob: typeof getCaptureProcessingJob;
  reprocessCapture: typeof reprocessCapture;
};

export const defaultCaptureClientApi: CaptureClientApi = {
  listDishCaptures,
  listDishProcessingStatuses,
  getDishProcessingStatus,
  createOrResumeServerCapture,
  uploadCapturePhotoSlot,
  deleteCapturePhotoSlot,
  submitServerCapture,
  getCaptureProcessingJob,
  reprocessCapture,
};

export function submitServerCapture(dishId: string, captureId: string): Promise<CaptureSessionDto> {
  return requestCaptureJson(
    rpc.admin.dishes[":id"].captures[":captureId"].submit.$post({
      param: { id: dishId, captureId },
    }),
  );
}
