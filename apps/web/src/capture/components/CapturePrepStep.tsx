import React from "react";
import {
  CAPTURE_PROTOCOL_RULES,
  captureAngleGroups,
  type CaptureSessionDto,
} from "@cardapio/contracts";
import type { PrepChecklistState } from "../hooks/useCaptureSession";
import { CaptureJobStatusCard } from "./CaptureJobStatusCard";

type CapturePrepStepProps = {
  prepChecks: PrepChecklistState;
  onChangePrepChecks: (next: PrepChecklistState) => void;
  photoCount: number;
  submittedHistory: CaptureSessionDto[];
  reprocessingCaptureId?: string | null;
  onRefreshJobs: () => void;
  onReprocessCapture: (captureId: string) => void;
  onStartCamera: () => void;
  onGoToReview: () => void;
};

export function CapturePrepStep({
  prepChecks,
  onChangePrepChecks,
  photoCount,
  submittedHistory,
  reprocessingCaptureId = null,
  onRefreshJobs,
  onReprocessCapture,
  onStartCamera,
  onGoToReview,
}: CapturePrepStepProps) {
  const allChecked = prepChecks.centered && prepChecks.cleanBackground && prepChecks.evenLighting;
  const checklistRef = React.useRef<HTMLFieldSetElement | null>(null);

  const handleRetakeFromHistory = () => {
    checklistRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    const firstCheckbox = checklistRef.current?.querySelector("input[type='checkbox']");
    if (firstCheckbox instanceof HTMLElement) {
      firstCheckbox.focus();
    }
  };

  return (
    <section className="capture-prep" aria-labelledby="prep-heading">
      <h2 id="prep-heading">Prepare o prato antes de fotografar</h2>
      <p className="lead">
        Para gerar um bom modelo 3D usando só o celular, siga os 3 passos rápidos abaixo. Você fará{" "}
        <strong>{CAPTURE_PROTOCOL_RULES.minTotalPhotos} fotos guiadas</strong> ao redor do prato.
      </p>

      <div className="prep-grid">
        <article className="prep-card">
          <h3>1. Prato e distância</h3>
          <p>
            Coloque o prato no centro da mesa, sem talheres ou embalagens em volta. Mantenha sempre
            a mesma distância.
          </p>
        </article>
        <article className="prep-card">
          <h3>2. Fundo simples</h3>
          <p>
            Prefira mesa fosca e neutra. Evite superfícies espelhadas ou fundos muito estampados.
          </p>
        </article>
        <article className="prep-card">
          <h3>3. Luz uniforme e lente limpa</h3>
          <p>
            Use luz difusa por igual, sem janela forte atrás do prato e sem sombra do celular. Limpe
            a lente antes de iniciar.
          </p>
        </article>
      </div>

      <fieldset ref={checklistRef} className="prep-checklist">
        <legend>Confirme antes de abrir a câmera</legend>
        <label className="check-item">
          <input
            type="checkbox"
            checked={prepChecks.centered}
            onChange={(event) =>
              onChangePrepChecks({ ...prepChecks, centered: event.target.checked })
            }
          />
          <span>Prato centralizado em superfície firme e livre ao redor</span>
        </label>
        <label className="check-item">
          <input
            type="checkbox"
            checked={prepChecks.cleanBackground}
            onChange={(event) =>
              onChangePrepChecks({ ...prepChecks, cleanBackground: event.target.checked })
            }
          />
          <span>Fundo simples, sem reflexos ou objetos extras</span>
        </label>
        <label className="check-item">
          <input
            type="checkbox"
            checked={prepChecks.evenLighting}
            onChange={(event) =>
              onChangePrepChecks({ ...prepChecks, evenLighting: event.target.checked })
            }
          />
          <span>Iluminação uniforme e lente da câmera limpa</span>
        </label>
      </fieldset>

      <div className="protocol-summary">
        <h3>Sequência guiada ({CAPTURE_PROTOCOL_RULES.minTotalPhotos} fotos mínimas)</h3>
        <ul>
          {captureAngleGroups.map((group) => {
            const spec = CAPTURE_PROTOCOL_RULES.groups[group];
            return (
              <li key={group}>
                <strong>{spec.label}</strong>: {spec.minPhotos} fotos — {spec.elevationGuide}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="actions">
        <button type="button" disabled={!allChecked} onClick={onStartCamera}>
          Iniciar câmera guiada
        </button>
        {photoCount > 0 && (
          <button type="button" className="secondary" onClick={onGoToReview}>
            Ir para revisão ({photoCount})
          </button>
        )}
      </div>

      {submittedHistory.length > 0 && (
        <section className="submitted-history">
          <h3>Capturas já enviadas</h3>
          <ul>
            {submittedHistory.map((item) => (
              <li key={item.id} className="submitted-history-item">
                <div className="submitted-history-row">
                  <span>
                    Enviada em{" "}
                    {new Date(item.submittedAt ?? item.createdAt).toLocaleString("pt-BR")}
                  </span>
                  <strong>{item.photos.length} fotos válidas</strong>
                </div>
                <CaptureJobStatusCard
                  job={item.processingJob}
                  reprocessing={reprocessingCaptureId === item.id}
                  onRefresh={onRefreshJobs}
                  onReprocess={() => onReprocessCapture(item.id)}
                  onRetakeCapture={handleRetakeFromHistory}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
