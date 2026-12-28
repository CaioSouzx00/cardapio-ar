import React from "react";
import "@google/model-viewer";

type ModelViewerElement = HTMLElement & {
  activateAR: () => void;
  canActivateAR: boolean;
};

type PublicArActionProps = {
  modelUrl: string;
  dishName: string;
  onUnsupported: () => void;
  onCancelled: () => void;
};

export function PublicArAction({
  modelUrl,
  dishName,
  onUnsupported,
  onCancelled,
}: PublicArActionProps) {
  const viewerRef = React.useRef<ModelViewerElement | null>(null);
  const [ready, setReady] = React.useState(false);
  const [status, setStatus] = React.useState<"idle" | "launching" | "cancelled">("idle");

  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;

    const handleLoad = () => {
      if (!viewer.canActivateAR) onUnsupported();
      else setReady(true);
    };
    const handleArStatus = (event: Event) => {
      const arStatus = (event as CustomEvent<{ status?: string }>).detail?.status;
      if (arStatus === "failed") onUnsupported();
      if (arStatus === "not-presenting" && status === "launching") {
        setStatus("cancelled");
        onCancelled();
      }
      if (arStatus === "presenting") setStatus("idle");
    };

    viewer.addEventListener("load", handleLoad);
    viewer.addEventListener("ar-status", handleArStatus);
    if (viewer.canActivateAR) handleLoad();
    return () => {
      viewer.removeEventListener("load", handleLoad);
      viewer.removeEventListener("ar-status", handleArStatus);
    };
  }, [onCancelled, onUnsupported, status]);

  function launchAr(): void {
    const viewer = viewerRef.current;
    if (!viewer?.canActivateAR) {
      onUnsupported();
      return;
    }
    setStatus("launching");
    try {
      viewer.activateAR();
    } catch {
      onUnsupported();
    }
  }

  return (
    <section className="public-ar-action" aria-label={`Realidade aumentada de ${dishName}`}>
      <p>
        Para posicionar o prato na mesa, o recurso abrirá a câmera e os sensores compatíveis do seu
        aparelho.
      </p>
      {React.createElement("model-viewer", {
        ref: (node: HTMLElement | null) => {
          viewerRef.current = node as ModelViewerElement | null;
        },
        src: modelUrl,
        ar: "",
        "ar-modes": "scene-viewer quick-look",
        "camera-controls": "",
        alt: `Modelo 3D de ${dishName}`,
        style: { position: "absolute", width: "1px", height: "1px", opacity: 0 },
      })}
      <button type="button" onClick={launchAr} disabled={!ready}>
        {ready ? "Abrir na câmera" : "Preparando experiência de AR…"}
      </button>
      {status === "cancelled" && (
        <p role="status">
          Experiência encerrada. Você pode continuar vendo o cardápio e a prévia 3D.
        </p>
      )}
    </section>
  );
}
