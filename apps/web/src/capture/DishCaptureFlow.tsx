import { CAPTURE_PROTOCOL_RULES, type DishDto } from "@cardapio/contracts";
import { CaptureCameraStep } from "./components/CaptureCameraStep";
import { CapturePrepStep } from "./components/CapturePrepStep";
import { CaptureReviewStep } from "./components/CaptureReviewStep";
import { defaultCaptureDraftStore, type CaptureDraftStore } from "./services/draft-storage";
import {
  defaultCaptureClientApi,
  useCaptureSession,
  type CaptureClientApi,
} from "./hooks/useCaptureSession";

export type { CaptureClientApi } from "./hooks/useCaptureSession";

type DishCaptureFlowProps = {
  dish: DishDto;
  onBack: () => void;
  draftStore?: CaptureDraftStore;
  captureApi?: CaptureClientApi;
};

export function DishCaptureFlow({
  dish,
  onBack,
  draftStore = defaultCaptureDraftStore,
  captureApi = defaultCaptureClientApi,
}: DishCaptureFlowProps) {
  const session = useCaptureSession(dish.id, draftStore, captureApi);

  return (
    <main className="capture-shell">
      <header className="capture-header">
        <div>
          <p className="eyebrow">Captura 3D guiada</p>
          <h1>{dish.name}</h1>
        </div>
        <button type="button" className="secondary" onClick={onBack}>
          Voltar aos pratos
        </button>
      </header>

      {session.resumedNotice && session.step !== "submitted" && (
        <div className="capture-banner info" role="status">
          <div>
            <strong>Captura em andamento retomada</strong>
            <p>
              {session.photoList.length} de {CAPTURE_PROTOCOL_RULES.minTotalPhotos} fotos mínimas
              salvas neste aparelho.
            </p>
          </div>
          <div className="banner-actions">
            <button type="button" onClick={() => session.setStep("camera")}>
              Continuar câmera
            </button>
            <button type="button" className="secondary" onClick={() => session.setStep("review")}>
              Revisar ({session.photoList.length})
            </button>
          </div>
        </div>
      )}

      {session.captureError && (
        <p className="error" role="alert">
          {session.captureError}
        </p>
      )}

      {session.step === "prep" && (
        <CapturePrepStep
          prepChecks={session.prepChecks}
          onChangePrepChecks={session.setPrepChecks}
          photoCount={session.photoList.length}
          submittedHistory={session.submittedHistory}
          onStartCamera={() => {
            session.setChecklistConfirmed(true);
            session.setRetakeReturnToReview(false);
            session.setStep("camera");
          }}
          onGoToReview={() => session.setStep("review")}
        />
      )}

      {session.step === "camera" && (
        <CaptureCameraStep
          photos={session.photos}
          photoCount={session.photoList.length}
          validation={session.validation}
          activeSlotKey={session.activeSlotKey}
          retakeMode={session.retakeReturnToReview}
          flashSuccess={session.flashSuccess}
          onSelectSlotKey={session.setActiveSlotKey}
          onClearRetake={() => session.setRetakeReturnToReview(false)}
          onCaptured={session.recordCapturedResult}
          onError={session.setCaptureError}
          onClearMessages={() => {
            session.setCaptureError("");
            session.setFlashSuccess("");
          }}
          onOpenGuide={() => session.setStep("prep")}
          onOpenReview={() => session.setStep("review")}
        />
      )}

      {session.step === "review" && (
        <CaptureReviewStep
          photos={session.photos}
          photoList={session.photoList}
          validation={session.validation}
          thumbnailUrls={session.thumbnailUrls}
          submitting={session.submitting}
          uploadProgress={session.uploadProgress}
          onBackToCamera={() => session.setStep("camera")}
          onRetakeSlot={session.startRetake}
          onRemovePhoto={session.removePhoto}
          onDiscardDraft={() => void session.discardDraft()}
          onSubmitCapture={() => void session.submitCapture()}
        />
      )}

      {session.step === "submitted" && session.lastSubmitted && (
        <section className="capture-submitted" role="status">
          <h2>Captura enviada com sucesso</h2>
          <p>
            O conjunto de <strong>{session.lastSubmitted.photos.length} fotos</strong> de{" "}
            <strong>{dish.name}</strong> foi validado pelo servidor, teve metadados de localização
            removidos e ficou registrado para a próxima etapa de geração 3D.
          </p>
          <div className="actions">
            <button type="button" onClick={onBack}>
              Voltar aos pratos
            </button>
            <button type="button" className="secondary" onClick={() => session.setStep("prep")}>
              Nova captura
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
