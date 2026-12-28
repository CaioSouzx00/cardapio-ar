import React from "react";
import type { PublicDishDto } from "@cardapio/contracts";
import { recordPhotoZoomReady } from "../shared/telemetry";

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.5;

type DishPhotoZoomModalProps = {
  dish: PublicDishDto;
  categoryLabel: string;
  formattedPrice: string;
  onClose: () => void;
};

export function DishPhotoZoomModal({
  dish,
  categoryLabel,
  formattedPrice,
  onClose,
}: DishPhotoZoomModalProps) {
  const [zoom, setZoom] = React.useState(MIN_ZOOM);
  const [imageFailed, setImageFailed] = React.useState(false);
  const openedAtRef = React.useRef(performance.now());
  const closeButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const titleId = `dish-photo-zoom-title-${dish.id}`;

  React.useEffect(() => {
    setZoom(MIN_ZOOM);
    setImageFailed(false);
    openedAtRef.current = performance.now();
  }, [dish.id, dish.coverImageUrl]);

  React.useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [onClose]);

  const zoomPercent = Math.round(zoom * 100);
  const canZoomIn = zoom < MAX_ZOOM && Boolean(dish.coverImageUrl) && !imageFailed;
  const canZoomOut = zoom > MIN_ZOOM && Boolean(dish.coverImageUrl) && !imageFailed;

  return (
    <div
      className="photo-zoom-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="photo-zoom-dialog">
        <header className="photo-zoom-header">
          <div>
            <p className="eyebrow">{categoryLabel}</p>
            <h2 id={titleId}>{dish.name}</h2>
          </div>
          <button ref={closeButtonRef} type="button" className="secondary" onClick={onClose}>
            Fechar foto
          </button>
        </header>

        <div className="photo-zoom-viewport" aria-label={`Foto ampliada de ${dish.name}`}>
          {dish.coverImageUrl && !imageFailed ? (
            <img
              src={dish.coverImageUrl}
              alt={`Foto ampliada: ${dish.name}`}
              className={zoom > MIN_ZOOM ? "photo-zoom-img zoomed" : "photo-zoom-img"}
              style={{ width: `${zoomPercent}%` }}
              decoding="async"
              onLoad={() => recordPhotoZoomReady(performance.now() - openedAtRef.current)}
              onClick={() => setZoom((prev) => (prev > MIN_ZOOM ? MIN_ZOOM : 2))}
              onError={() => setImageFailed(true)}
            />
          ) : (
            <div
              className="menu-cover-fallback photo-zoom-placeholder"
              role="img"
              aria-label={`Foto indisponível: ${dish.name}`}
            >
              <span aria-hidden="true">🍽</span>
              <small>Foto indisponível no momento</small>
            </div>
          )}
        </div>

        <div className="photo-zoom-controls" role="toolbar" aria-label="Controles de zoom da foto">
          <button
            type="button"
            className="secondary"
            disabled={!canZoomOut}
            onClick={() => setZoom((prev) => Math.max(MIN_ZOOM, prev - ZOOM_STEP))}
          >
            Reduzir zoom (-)
          </button>
          <span className="photo-zoom-level" aria-live="polite">
            Zoom: {zoomPercent}%
          </span>
          <button
            type="button"
            className="secondary"
            disabled={!canZoomIn}
            onClick={() => setZoom((prev) => Math.min(MAX_ZOOM, prev + ZOOM_STEP))}
          >
            Aumentar zoom (+)
          </button>
          <button
            type="button"
            className="secondary"
            disabled={zoom === MIN_ZOOM}
            onClick={() => setZoom(MIN_ZOOM)}
          >
            Resetar zoom
          </button>
        </div>

        <div className="photo-zoom-meta">
          <strong className="photo-zoom-price">{formattedPrice}</strong>
          {dish.description && <p>{dish.description}</p>}
          <small className="photo-zoom-hint">
            Toque na foto ou use os botões para aproximar e arraste para explorar os detalhes.
          </small>
        </div>
      </div>
    </div>
  );
}
