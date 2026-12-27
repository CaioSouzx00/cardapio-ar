import {
  CAPTURE_PROTOCOL_RULES,
  allowedCaptureMimeTypes,
  isResolutionSufficient,
  orientationFromDimensions,
  type AllowedCaptureMimeType,
  type CaptureOrientation,
  type CaptureSource,
} from "@cardapio/contracts";

export type CameraUnavailableReason =
  "insecure_context" | "unsupported" | "permission_denied" | "not_found" | "in_use" | "unknown";

export type CapturedFrameResult = {
  blob: Blob;
  mimeType: AllowedCaptureMimeType;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  capturedAt: string;
};

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
};

type ImageCaptureConstructor = new (
  track: MediaStreamTrack,
) => {
  takePhoto?: () => Promise<Blob>;
};

const MAX_OUTPUT_LONG_EDGE_PX = 2560;
const JPEG_ENCODE_QUALITY = 0.92;

export function mapCameraError(error: unknown): CameraUnavailableReason {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "insecure_context";
  }
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "permission_denied";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "not_found";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "in_use";
  }
  return "unknown";
}

export function cameraErrorMessage(reason: CameraUnavailableReason): string {
  switch (reason) {
    case "insecure_context":
      return "A câmera ao vivo exige conexão segura (HTTPS). Use HTTPS no celular ou envie as fotos pela opção alternativa abaixo.";
    case "unsupported":
      return "Este navegador não oferece suporte à câmera ao vivo. Use a captura alternativa abaixo.";
    case "permission_denied":
      return "Permissão da câmera negada. Libere o acesso à câmera nas configurações do navegador e toque em Tentar novamente.";
    case "not_found":
      return "Nenhuma câmera traseira disponível foi encontrada neste dispositivo.";
    case "in_use":
      return "A câmera está sendo usada por outro aplicativo ou foi interrompida. Feche outros apps e tente retomar.";
    case "unknown":
      return "Não foi possível iniciar a câmera agora. Tente retomar ou use a captura alternativa.";
  }
}

export async function requestRearCameraStream(): Promise<MediaStream> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw Object.assign(new Error("Insecure context"), { name: "SecurityError" });
  }
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error("MediaDevices unsupported"), { name: "NotSupportedError" });
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: CAPTURE_PROTOCOL_RULES.recommendedWidthPx },
        height: { ideal: CAPTURE_PROTOCOL_RULES.recommendedHeightPx },
      },
    });
  } catch (error) {
    const reason = mapCameraError(error);
    if (reason === "permission_denied" || reason === "insecure_context") {
      throw error;
    }
    return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
  }
}

export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

async function encodeSourceAsJpeg(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Não foi possível preparar a imagem no navegador.");
  }
  context.drawImage(source, 0, 0, width, height);

  const jpegBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("Falha ao codificar imagem JPEG."))),
      "image/jpeg",
      JPEG_ENCODE_QUALITY,
    );
  });

  if (jpegBlob.size > CAPTURE_PROTOCOL_RULES.maxPhotoByteSize) {
    throw new Error("A foto capturada excedeu o tamanho máximo permitido (15 MB).");
  }
  return jpegBlob;
}

async function decodeImageOriented(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" }).catch(() =>
      createImageBitmap(blob),
    );
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Não foi possível decodificar a imagem."));
      element.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function assertSufficientResolution(width: number, height: number): void {
  if (!isResolutionSufficient(width, height)) {
    throw new Error(
      `Resolução insuficiente (${width}×${height} px). Mínimo exigido: ${CAPTURE_PROTOCOL_RULES.minShortSidePx}×${CAPTURE_PROTOCOL_RULES.minLongSidePx} px.`,
    );
  }
}

async function normalizeBlobViaCanvas(
  blob: Blob,
  captureSource: CaptureSource,
): Promise<CapturedFrameResult> {
  if (blob.size <= 0) {
    throw new Error("O arquivo de imagem está vazio.");
  }
  if (blob.size > CAPTURE_PROTOCOL_RULES.maxPhotoByteSize) {
    throw new Error("A imagem ultrapassa o limite máximo de 15 MB.");
  }
  if (!allowedCaptureMimeTypes.includes(blob.type as AllowedCaptureMimeType)) {
    throw new Error("Formato inválido. Envie apenas imagens JPEG, PNG ou WebP.");
  }

  const decoded = await decodeImageOriented(blob);
  try {
    assertSufficientResolution(decoded.width, decoded.height);

    // Cap high-megapixel outputs at 2560px on the long edge to avoid mobile canvas memory limits.
    const rawLongEdge = Math.max(decoded.width, decoded.height);
    const scale = rawLongEdge > MAX_OUTPUT_LONG_EDGE_PX ? MAX_OUTPUT_LONG_EDGE_PX / rawLongEdge : 1;
    const width = Math.round(decoded.width * scale);
    const height = Math.round(decoded.height * scale);

    const jpegBlob = await encodeSourceAsJpeg(decoded.source, width, height);
    return {
      blob: jpegBlob,
      mimeType: "image/jpeg",
      width,
      height,
      orientation: orientationFromDimensions(width, height),
      captureSource,
      capturedAt: new Date().toISOString(),
    };
  } finally {
    decoded.close();
  }
}

function getImageCaptureConstructor(): ImageCaptureConstructor | null {
  const candidate = (globalThis as { ImageCapture?: ImageCaptureConstructor }).ImageCapture;
  return typeof candidate === "function" ? candidate : null;
}

export async function captureFrameFromCamera(
  video: HTMLVideoElement,
  stream: MediaStream,
): Promise<CapturedFrameResult> {
  const track = stream.getVideoTracks()[0];
  const ImageCaptureApi = getImageCaptureConstructor();

  if (track && ImageCaptureApi) {
    try {
      const imageCapture = new ImageCaptureApi(track);
      if (typeof imageCapture.takePhoto === "function") {
        const rawPhoto = await imageCapture.takePhoto();
        return await normalizeBlobViaCanvas(rawPhoto, "image_capture");
      }
    } catch {
      // Fallback to live video frame capture when takePhoto fails on specific hardware.
    }
  }

  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) {
    throw new Error("A câmera ainda está inicializando. Aguarde um instante e tente novamente.");
  }
  assertSufficientResolution(width, height);

  const blob = await encodeSourceAsJpeg(video, width, height);
  return {
    blob,
    mimeType: "image/jpeg",
    width,
    height,
    orientation: orientationFromDimensions(width, height),
    captureSource: "live_camera",
    capturedAt: new Date().toISOString(),
  };
}

export async function processFallbackImageFile(file: File): Promise<CapturedFrameResult> {
  return normalizeBlobViaCanvas(file, "file_fallback");
}
