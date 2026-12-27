import React from "react";
import {
  CAPTURE_PROTOCOL_RULES,
  CAPTURE_REQUIRED_SLOTS,
  captureAngleGroups,
  type CaptureValidationResult,
} from "@cardapio/contracts";
import { describeSlot, nextExtraSlotKey } from "../services/capture-helpers";
import { CapturePreviewModal } from "./CapturePreviewModal";
import { CaptureSlotCard } from "./CaptureSlotCard";
import type { LocalDraftPhoto } from "../services/draft-storage";

type CaptureReviewStepProps = {
  photos: Record<string, LocalDraftPhoto>;
  photoList: LocalDraftPhoto[];
  validation: CaptureValidationResult;
  thumbnailUrls: Record<string, string>;
  submitting: boolean;
  uploadProgress: { current: number; total: number } | null;
  onBackToCamera: () => void;
  onRetakeSlot: (slotKey: string) => void;
  onRemovePhoto: (slotKey: string) => void;
  onDiscardDraft: () => void;
  onSubmitCapture: () => void;
};

export function CaptureReviewStep({
  photos,
  photoList,
  validation,
  thumbnailUrls,
  submitting,
  uploadProgress,
  onBackToCamera,
  onRetakeSlot,
  onRemovePhoto,
  onDiscardDraft,
  onSubmitCapture,
}: CaptureReviewStepProps) {
  const [previewSlotKey, setPreviewSlotKey] = React.useState<string | null>(null);

  function handleRemove(slotKey: string) {
    if (previewSlotKey === slotKey) setPreviewSlotKey(null);
    onRemovePhoto(slotKey);
  }

  return (
    <section className="capture-review" aria-labelledby="review-heading">
      <div className="review-header">
        <div>
          <h2 id="review-heading">Revisão antes do envio</h2>
          <p>
            {validation.totalCaptured} de {CAPTURE_PROTOCOL_RULES.minTotalPhotos} fotos mínimas
            {validation.complete
              ? " · Conjunto pronto para envio."
              : ` · Faltam ${validation.missingRequiredSlots.length} posições obrigatórias.`}
          </p>
        </div>
        <button type="button" className="secondary" onClick={onBackToCamera}>
          Voltar para câmera
        </button>
      </div>

      <div className={`completeness-card ${validation.complete ? "ok" : "blocked"}`} role="status">
        {validation.complete ? (
          <p>
            Todas as voltas obrigatórias foram concluídas (
            {validation.groupProgress.ring_low.captured}/12 baixa,{" "}
            {validation.groupProgress.ring_high.captured}/6 elevada,{" "}
            {validation.groupProgress.top.captured}/2 topo).
          </p>
        ) : (
          <div>
            <strong>Envio bloqueado: conjunto incompleto</strong>
            <ul>
              {captureAngleGroups.map((group) => {
                const spec = CAPTURE_PROTOCOL_RULES.groups[group];
                const prog = validation.groupProgress[group];
                if (prog.missingSlots.length === 0) return null;
                return (
                  <li key={group}>
                    {spec.shortLabel}: {prog.captured}/{prog.required} (faltam{" "}
                    {prog.missingSlots.length})
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {captureAngleGroups.map((group) => {
        const spec = CAPTURE_PROTOCOL_RULES.groups[group];
        const groupSlots = CAPTURE_REQUIRED_SLOTS.filter((slot) => slot.angleGroup === group);
        const extraPhotos = photoList.filter(
          (photo) =>
            photo.metadata.angleGroup === group &&
            !groupSlots.some((slot) => slot.slotKey === photo.slotKey),
        );
        const extraSlot =
          validation.totalCaptured < CAPTURE_PROTOCOL_RULES.maxTotalPhotos
            ? nextExtraSlotKey(photos, group)
            : null;

        return (
          <section key={group} className="review-group">
            <div className="review-group-head">
              <h3>
                {spec.label} ({validation.groupProgress[group].captured}/{spec.minPhotos})
              </h3>
              {extraSlot && (
                <button type="button" className="secondary" onClick={() => onRetakeSlot(extraSlot)}>
                  + Foto extra
                </button>
              )}
            </div>

            <div className="review-grid">
              {groupSlots.map((slot) => (
                <CaptureSlotCard
                  key={slot.slotKey}
                  slotKey={slot.slotKey}
                  label={slot.label}
                  photo={photos[slot.slotKey]}
                  thumbnailUrl={thumbnailUrls[slot.slotKey]}
                  onPreview={setPreviewSlotKey}
                  onRetake={onRetakeSlot}
                  onRemove={handleRemove}
                />
              ))}
              {extraPhotos.map((extra) => (
                <CaptureSlotCard
                  key={extra.slotKey}
                  slotKey={extra.slotKey}
                  label={describeSlot(extra.slotKey).label}
                  photo={extra}
                  thumbnailUrl={thumbnailUrls[extra.slotKey]}
                  onPreview={setPreviewSlotKey}
                  onRetake={onRetakeSlot}
                  onRemove={handleRemove}
                />
              ))}
            </div>
          </section>
        );
      })}

      {uploadProgress && (
        <p className="capture-toast" role="status">
          Enviando foto {uploadProgress.current} de {uploadProgress.total}…
        </p>
      )}

      <div className="review-footer">
        <button
          type="button"
          className="danger"
          disabled={submitting || photoList.length === 0}
          onClick={onDiscardDraft}
        >
          Descartar rascunho
        </button>
        <button
          type="button"
          disabled={!validation.complete || submitting}
          onClick={onSubmitCapture}
        >
          {submitting ? "Enviando captura…" : "Enviar conjunto de fotos"}
        </button>
      </div>

      {previewSlotKey && photos[previewSlotKey] && thumbnailUrls[previewSlotKey] && (
        <CapturePreviewModal
          imageUrl={thumbnailUrls[previewSlotKey]!}
          label={describeSlot(previewSlotKey).label}
          onRetake={() => {
            const target = previewSlotKey;
            setPreviewSlotKey(null);
            onRetakeSlot(target);
          }}
          onClose={() => setPreviewSlotKey(null)}
        />
      )}
    </section>
  );
}
