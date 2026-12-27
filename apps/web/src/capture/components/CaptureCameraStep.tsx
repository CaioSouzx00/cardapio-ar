import React from "react";
import {
  CAPTURE_PROTOCOL_RULES,
  CAPTURE_REQUIRED_SLOTS,
  captureAngleGroups,
  type CaptureAngleGroup,
  type CaptureValidationResult,
} from "@cardapio/contracts";
import {
  captureFrameFromCamera,
  processFallbackImageFile,
  type CapturedFrameResult,
} from "../services/camera-utils";
import { CaptureOverlay } from "./CaptureOverlay";
import { describeSlot, nextPendingSlotKey } from "../services/capture-helpers";
import type { LocalDraftPhoto } from "../services/draft-storage";
import { useRearCamera } from "../hooks/useRearCamera";

type CaptureCameraStepProps = {
  photos: Record<string, LocalDraftPhoto>;
  photoCount: number;
  validation: CaptureValidationResult;
  activeSlotKey: string;
  retakeMode: boolean;
  flashSuccess: string;
  onSelectSlotKey: (slotKey: string) => void;
  onClearRetake: () => void;
  onCaptured: (result: CapturedFrameResult) => void;
  onError: (message: string) => void;
  onClearMessages: () => void;
  onOpenGuide: () => void;
  onOpenReview: () => void;
};

export function CaptureCameraStep({
  photos,
  photoCount,
  validation,
  activeSlotKey,
  retakeMode,
  flashSuccess,
  onSelectSlotKey,
  onClearRetake,
  onCaptured,
  onError,
  onClearMessages,
  onOpenGuide,
  onOpenReview,
}: CaptureCameraStepProps) {
  const [capturing, setCapturing] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const camera = useRearCamera();

  const activeSlot = React.useMemo(() => describeSlot(activeSlotKey), [activeSlotKey]);
  const activeGroupSlots = React.useMemo(
    () => CAPTURE_REQUIRED_SLOTS.filter((slot) => slot.angleGroup === activeSlot.angleGroup),
    [activeSlot.angleGroup],
  );

  async function runCapture(action: () => Promise<CapturedFrameResult>) {
    if (capturing) return;
    setCapturing(true);
    onClearMessages();
    try {
      onCaptured(await action());
    } catch (error) {
      onError(error instanceof Error ? error.message : "Erro ao capturar a foto.");
    } finally {
      setCapturing(false);
    }
  }

  function handleSelectRing(group: CaptureAngleGroup) {
    onClearRetake();
    onSelectSlotKey(nextPendingSlotKey(photos, group));
  }

  const progressPercent = Math.min(
    100,
    Math.round((validation.totalCaptured / CAPTURE_PROTOCOL_RULES.minTotalPhotos) * 100),
  );

  return (
    <section className="capture-camera-stage" aria-label="Câmera guiada">
      <div className="stage-top-bar">
        <div className="progress-meta">
          <span>
            Progresso: <strong>{validation.totalCaptured}</strong> /{" "}
            {CAPTURE_PROTOCOL_RULES.minTotalPhotos} mín.
          </span>
          <span className="orientation-chip">
            {camera.viewportOrientation === "portrait" ? "Retrato" : "Paisagem"}
            {camera.streamResolution
              ? ` · ${camera.streamResolution.width}×${camera.streamResolution.height}`
              : ""}
          </span>
        </div>
        <div
          className="progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={CAPTURE_PROTOCOL_RULES.minTotalPhotos}
          aria-valuenow={Math.min(validation.totalCaptured, CAPTURE_PROTOCOL_RULES.minTotalPhotos)}
        >
          <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
        </div>

        <div className="ring-tabs" role="tablist" aria-label="Anéis de ângulo">
          {captureAngleGroups.map((group) => {
            const spec = CAPTURE_PROTOCOL_RULES.groups[group];
            const groupProg = validation.groupProgress[group];
            const isSelected = activeSlot.angleGroup === group;
            return (
              <button
                key={group}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`ring-tab ${isSelected ? "active" : ""}`}
                onClick={() => handleSelectRing(group)}
              >
                <span>{spec.shortLabel}</span>
                <strong>
                  {groupProg.captured}/{groupProg.required}
                </strong>
              </button>
            );
          })}
        </div>
      </div>

      {camera.interrupted && (
        <div className="capture-banner warning" role="status">
          <div>
            <strong>Captura pausada ao sair da tela</strong>
            <p>Suas {photoCount} fotos continuam salvas. Toque para reativar a câmera.</p>
          </div>
          <button type="button" onClick={() => void camera.startCamera()}>
            Retomar câmera
          </button>
        </div>
      )}

      <div className={`capture-viewfinder ${camera.viewportOrientation}`}>
        <video
          ref={camera.videoRef}
          playsInline
          muted
          autoPlay
          onLoadedMetadata={() => camera.syncResolutionFromVideo()}
        />

        <CaptureOverlay
          activeSlot={activeSlot}
          groupSlots={activeGroupSlots}
          photos={photos}
          retakeMode={retakeMode}
        />

        {camera.cameraError && (
          <div className="camera-fallback-overlay" role="alert">
            <p>{camera.cameraError}</p>
            <div className="actions">
              <button type="button" onClick={() => void camera.startCamera()}>
                Tentar câmera novamente
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => fileInputRef.current?.click()}
              >
                Usar foto do aparelho
              </button>
            </div>
          </div>
        )}
      </div>

      {flashSuccess && (
        <p className="capture-toast" role="status">
          {flashSuccess}
        </p>
      )}

      <div className="camera-controls">
        <button type="button" className="secondary" onClick={onOpenGuide}>
          Guia
        </button>
        <button
          type="button"
          className="shutter-button"
          disabled={!camera.cameraReady || capturing}
          onClick={() => {
            if (!camera.videoRef.current || !camera.streamRef.current) return;
            const video = camera.videoRef.current;
            const stream = camera.streamRef.current;
            void runCapture(() => captureFrameFromCamera(video, stream));
          }}
        >
          {capturing ? "Salvando…" : "Capturar foto"}
        </button>
        <button type="button" className="secondary" onClick={onOpenReview}>
          Revisar ({photoCount})
        </button>
      </div>

      <div className="fallback-row">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          aria-label="Selecionar foto alternativa"
          className="visually-hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void runCapture(() => processFallbackImageFile(file));
          }}
        />
        <button
          type="button"
          className="link-button"
          disabled={capturing}
          onClick={() => fileInputRef.current?.click()}
        >
          Problemas com a câmera? Enviar foto desta posição pelo seletor do celular
        </button>
      </div>
    </section>
  );
}
