import { orientationLabel } from "../services/capture-helpers";
import type { LocalDraftPhoto } from "../services/draft-storage";

type CaptureSlotCardProps = {
  slotKey: string;
  label: string;
  photo: LocalDraftPhoto | undefined;
  thumbnailUrl: string | undefined;
  onPreview: (slotKey: string) => void;
  onRetake: (slotKey: string) => void;
  onRemove: (slotKey: string) => void;
};

export function CaptureSlotCard({
  slotKey,
  label,
  photo,
  thumbnailUrl,
  onPreview,
  onRetake,
  onRemove,
}: CaptureSlotCardProps) {
  return (
    <article className={`slot-card ${photo ? "filled" : "missing"}`}>
      <div className="slot-thumb">
        {photo && thumbnailUrl ? (
          <button
            type="button"
            className="thumb-button"
            onClick={() => onPreview(slotKey)}
          >
            <img src={thumbnailUrl} alt={label} />
          </button>
        ) : (
          <span className="missing-label">Pendente</span>
        )}
      </div>
      <div className="slot-body">
        <strong>{label}</strong>
        {photo ? (
          <small>
            {photo.width}×{photo.height} · {orientationLabel(photo.metadata.orientation)}
          </small>
        ) : (
          <small>Posição obrigatória faltante</small>
        )}
        <div className="slot-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => onRetake(slotKey)}
          >
            {photo ? "Refazer" : "Capturar"}
          </button>
          {photo && (
            <button
              type="button"
              className="danger"
              onClick={() => onRemove(slotKey)}
            >
              Remover
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
