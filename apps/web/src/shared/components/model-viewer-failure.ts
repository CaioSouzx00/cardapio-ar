import type { ViewerFallbackCategory } from "@cardapio/contracts";

export type ViewerFailureInfo = {
  category: ViewerFallbackCategory;
  message: string;
  recoverable: boolean;
};

export const VIEWER_FAILURE_MESSAGES: Readonly<Record<ViewerFallbackCategory, string>> = {
  unsupported_device: "Visualização 3D não suportada neste navegador ou aparelho.",
  offline: "Você está sem conexão no momento. Exibindo a foto do prato.",
  network_error:
    "Não foi possível carregar a visualização interativa agora. Exibindo a foto do prato.",
  model_missing:
    "A visualização interativa deste prato não está disponível no momento. Exibindo a foto do prato.",
  model_corrupt:
    "Não foi possível abrir a visualização interativa deste prato. Exibindo a foto do prato.",
  unsupported_format:
    "Este formato de visualização não é compatível com seu aparelho. Exibindo a foto do prato.",
  permission_denied:
    "A permissão necessária para abrir a visualização foi negada. Exibindo a foto do prato.",
  out_of_memory:
    "Memória insuficiente no aparelho para a visualização interativa. Exibindo a foto do prato.",
  runtime_error: "A visualização interativa encontrou um problema e voltou para a foto do prato.",
};

const RECOVERABLE_CATEGORIES: ReadonlySet<ViewerFallbackCategory> = new Set([
  "offline",
  "network_error",
  "permission_denied",
  "out_of_memory",
  "runtime_error",
]);

const GLB_MAGIC_LE = 0x46546c67;
const GLB_JSON_CHUNK_LE = 0x4e4f534a;
const SUPPORTED_REQUIRED_EXTENSIONS: ReadonlySet<string> = new Set(["EXT_meshopt_compression"]);
const ALLOWED_BINARY_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "",
  "model/gltf-binary",
  "application/octet-stream",
  "binary/octet-stream",
]);

export class ViewerTypedError extends Error {
  constructor(public readonly category: ViewerFallbackCategory) {
    super(VIEWER_FAILURE_MESSAGES[category]);
    this.name = "ViewerTypedError";
  }
}

export function createViewerFailure(category: ViewerFallbackCategory): ViewerFailureInfo {
  return {
    category,
    message: VIEWER_FAILURE_MESSAGES[category],
    recoverable: RECOVERABLE_CATEGORIES.has(category),
  };
}

export function detectViewer3dSupport(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (
    typeof window.WebGLRenderingContext === "undefined" &&
    typeof window.WebGL2RenderingContext === "undefined"
  ) {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const context =
      canvas.getContext("webgl2") ??
      canvas.getContext("webgl") ??
      canvas.getContext("experimental-webgl");
    if (!context || typeof context !== "object") {
      return false;
    }
    if ("getExtension" in context && typeof context.getExtension === "function") {
      const loseExt = context.getExtension("WEBGL_lose_context") as {
        loseContext?: () => void;
      } | null;
      loseExt?.loseContext?.();
    }
    return true;
  } catch {
    return false;
  }
}

export function inspectGlbPayload(
  buffer: ArrayBuffer,
  contentType: string | null,
): ViewerFallbackCategory | null {
  if (buffer.byteLength === 0) {
    return "model_missing";
  }
  const normalizedMime = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_BINARY_CONTENT_TYPES.has(normalizedMime)) {
    return "unsupported_format";
  }
  if (buffer.byteLength < 4) {
    return "unsupported_format";
  }

  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== GLB_MAGIC_LE) {
    return "unsupported_format";
  }
  if (buffer.byteLength < 20) {
    return "model_corrupt";
  }

  const version = view.getUint32(4, true);
  if (version !== 2) {
    return "unsupported_format";
  }

  const declaredLength = view.getUint32(8, true);
  if (declaredLength < 20 || declaredLength > buffer.byteLength) {
    return "model_corrupt";
  }

  const jsonChunkLength = view.getUint32(12, true);
  const jsonChunkType = view.getUint32(16, true);
  if (
    jsonChunkType !== GLB_JSON_CHUNK_LE ||
    jsonChunkLength === 0 ||
    20 + jsonChunkLength > declaredLength
  ) {
    return "model_corrupt";
  }

  try {
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(
      new Uint8Array(buffer, 20, jsonChunkLength),
    );
    const parsed: unknown = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "model_corrupt";
    }
    if ("extensionsRequired" in parsed && Array.isArray(parsed.extensionsRequired)) {
      for (const ext of parsed.extensionsRequired) {
        if (typeof ext === "string" && !SUPPORTED_REQUIRED_EXTENSIONS.has(ext)) {
          return "unsupported_format";
        }
      }
    }
  } catch {
    return "model_corrupt";
  }

  return null;
}

export function classifyHttpStatusFailure(status: number): ViewerFallbackCategory {
  if (status === 401 || status === 403) return "permission_denied";
  if (status === 404 || status === 410) return "model_missing";
  if (status === 415) return "unsupported_format";
  return "network_error";
}

export function classifyViewerException(
  error: unknown,
  isOnline?: boolean,
): ViewerFallbackCategory {
  if (error instanceof ViewerTypedError) {
    return error.category;
  }

  const online = isOnline ?? (typeof navigator === "undefined" ? true : navigator.onLine !== false);
  if (!online) {
    return "offline";
  }

  if (error instanceof RangeError) {
    return "out_of_memory";
  }

  const name =
    typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
      ? error.name
      : "";
  const message =
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
      ? error.message
      : "";

  if (name === "NotAllowedError" || name === "SecurityError") {
    return "permission_denied";
  }
  if (/out of memory|insufficient memory|allocation failed|context lost/i.test(message)) {
    return "out_of_memory";
  }
  if (/webgl/i.test(message) && /not supported|creating|context|unavailable/i.test(message)) {
    return "unsupported_device";
  }
  if (/unsupported|ktx2|draco|usdz/i.test(message)) {
    return "unsupported_format";
  }
  if (name === "TimeoutError" || name === "AbortError") {
    return "network_error";
  }
  if (error instanceof TypeError && /fetch|network|load failed/i.test(message)) {
    return "network_error";
  }
  return "runtime_error";
}
