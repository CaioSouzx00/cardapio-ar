import React from "react";

type CapturePreviewModalProps = {
  imageUrl: string;
  label: string;
  onRetake: () => void;
  onClose: () => void;
};

export function CapturePreviewModal({
  imageUrl,
  label,
  onRetake,
  onClose,
}: CapturePreviewModalProps) {
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="preview-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Visualização da foto"
    >
      <div className="preview-dialog">
        <img src={imageUrl} alt={label} />
        <div className="actions">
          <button type="button" onClick={onRetake}>
            Refazer foto
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
