import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import {
  apiErrorCodeSchema,
  type ApiErrorCode,
  type CaptureValidationResult,
} from "@cardapio/contracts";

export const api = hc<ApiType>("/api", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, { credentials: "same-origin", ...init }),
});

// Hono hc<ApiType> only infers `json` payloads from validator middleware; API routes validate JSON with Zod inside handlers.
export function jsonInit(body: unknown): { init: RequestInit } {
  return {
    init: {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  };
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly validation: CaptureValidationResult | undefined;

  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    options?: {
      status?: number;
      validation?: CaptureValidationResult | undefined;
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = options?.status ?? 400;
    this.validation = options?.validation;
  }
}

const DEFAULT_ERROR_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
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
  cover_image_required:
    "Cadastre uma foto de capa válida (HTTPS) no prato antes de publicar ou manter um modelo 3D no cardápio.",
};

function resolveErrorCode(rawError: unknown, status: number): ApiErrorCode {
  const parsed = apiErrorCodeSchema.safeParse(rawError);
  if (parsed.success) return parsed.data;
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden_origin";
  if (status === 404) return "not_found";
  if (status === 409) return "dish_conflict";
  if (status === 429) return "try_again_later";
  if (status >= 400 && status < 500) return "invalid_request";
  return "internal_error";
}

type RequestMessages = Partial<Record<ApiErrorCode, string>>;

type HttpResponseLike = Pick<Response, "ok" | "status" | "json">;

async function throwResponseError(
  response: HttpResponseLike,
  options?: { fallbackMessage?: string; messages?: RequestMessages },
): Promise<never> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
    validation?: CaptureValidationResult;
  };
  const code = resolveErrorCode(body.error, response.status);
  const message =
    options?.messages?.[code] ??
    DEFAULT_ERROR_MESSAGES[code] ??
    options?.fallbackMessage ??
    "Não foi possível concluir a comunicação com o servidor.";
  throw new ApiError(code, message, {
    status: response.status,
    validation: body.validation,
  });
}

export async function requestJson<T>(
  request: Promise<HttpResponseLike>,
  options?: { fallbackMessage?: string; messages?: RequestMessages },
): Promise<T> {
  const response = await request;
  if (!response.ok) {
    return throwResponseError(response, options);
  }
  return (await response.json()) as T;
}

export async function requestVoid(
  request: Promise<HttpResponseLike>,
  options?: { fallbackMessage?: string; messages?: RequestMessages },
): Promise<void> {
  const response = await request;
  if (!response.ok) {
    return throwResponseError(response, options);
  }
}

export function getErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}
