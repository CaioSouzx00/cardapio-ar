import React from "react";
import "@google/model-viewer";
import {
  createViewerFailure,
  type ViewerFailureInfo,
} from "../shared/components/model-viewer-failure";
import { recordMediaResource } from "../shared/telemetry";

type ModelViewerElement = HTMLElement & {
  activateAR: () => void;
  canActivateAR: boolean;
};

type PublicDishViewerProps = {
  modelUrl: string;
  dishName: string;
  selectionStartedAt: number;
  onVisible: (durationMs: number) => void;
  onFailure: (failure: ViewerFailureInfo) => void;
  onArStarted?: () => void;
  onArUnavailable?: () => void;
};

type ArExperienceState = "loading" | "available" | "launching" | "unavailable" | "cancelled";

export function PublicDishViewer({
  modelUrl,
  dishName,
  selectionStartedAt,
  onVisible,
  onFailure,
  onArStarted = () => undefined,
  onArUnavailable = () => undefined,
}: PublicDishViewerProps) {
  const viewerRef = React.useRef<ModelViewerElement | null>(null);
  const experienceRef = React.useRef<ArExperienceState>("loading");
  const selectionStartedAtRef = React.useRef(selectionStartedAt);
  const onVisibleRef = React.useRef(onVisible);
  const onFailureRef = React.useRef(onFailure);
  const onArUnavailableRef = React.useRef(onArUnavailable);
  const arUnavailableReportedRef = React.useRef(false);
  const [modelReady, setModelReady] = React.useState(false);
  const [arState, setArState] = React.useState<ArExperienceState>("loading");

  React.useEffect(() => {
    onFailureRef.current = onFailure;
    onArUnavailableRef.current = onArUnavailable;
  }, [onArUnavailable, onFailure]);

  React.useEffect(() => {
    selectionStartedAtRef.current = selectionStartedAt;
    onVisibleRef.current = onVisible;
  }, [onVisible, selectionStartedAt]);

  React.useEffect(() => {
    setModelReady(false);
    experienceRef.current = "loading";
    setArState("loading");
    arUnavailableReportedRef.current = false;
  }, [modelUrl]);

  const reportArUnavailable = React.useCallback(() => {
    if (arUnavailableReportedRef.current) return;
    arUnavailableReportedRef.current = true;
    onArUnavailableRef.current();
  }, []);

  React.useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;

    const setExperienceState = (state: ArExperienceState) => {
      experienceRef.current = state;
      setArState(state);
    };
    const handleLoad = () => {
      setModelReady(true);
      setExperienceState(viewer.canActivateAR ? "available" : "unavailable");
      if (!viewer.canActivateAR) reportArUnavailable();
      recordMediaResource(modelUrl, "glb");
      onVisibleRef.current(Math.max(0, performance.now() - selectionStartedAtRef.current));
    };
    const handleError = () => {
      const category = navigator.onLine === false ? "offline" : "network_error";
      onFailureRef.current(createViewerFailure(category));
    };
    const handleArStatus = (event: Event) => {
      const status = (event as CustomEvent<{ status?: string }>).detail?.status;
      if (status === "failed") {
        setExperienceState("unavailable");
        reportArUnavailable();
      }
      if (status === "presenting") setExperienceState("available");
      if (status === "not-presenting" && experienceRef.current === "launching") {
        setExperienceState("cancelled");
      }
    };

    viewer.addEventListener("load", handleLoad);
    viewer.addEventListener("error", handleError);
    viewer.addEventListener("ar-status", handleArStatus);
    return () => {
      viewer.removeEventListener("load", handleLoad);
      viewer.removeEventListener("error", handleError);
      viewer.removeEventListener("ar-status", handleArStatus);
    };
  }, [modelUrl, reportArUnavailable]);

  function launchAr(): void {
    const viewer = viewerRef.current;
    if (!viewer?.canActivateAR) {
      experienceRef.current = "unavailable";
      setArState("unavailable");
      reportArUnavailable();
      return;
    }

    onArStarted();
    experienceRef.current = "launching";
    setArState("launching");
    try {
      viewer.activateAR();
    } catch {
      experienceRef.current = "unavailable";
      setArState("unavailable");
      reportArUnavailable();
    }
  }

  const statusMessage = (() => {
    if (arState === "loading") {
      return "Preparando a visualização. Depois, mova o aparelho para encontrar uma superfície plana.";
    }
    if (arState === "unavailable") {
      return "AR não está disponível neste aparelho. Você ainda pode girar o prato em 3D.";
    }
    if (arState === "launching") return "Abrindo a experiência de AR…";
    if (arState === "cancelled") {
      return "Experiência encerrada. Você pode continuar vendo o prato em 3D ou usar a foto 2D.";
    }
    return "Mova o aparelho para encontrar uma superfície plana e toque para posicionar o prato.";
  })();

  return (
    <section className="public-dish-viewer" aria-label={`Visualização de ${dishName}`}>
      {React.createElement("model-viewer", {
        ref: (node: HTMLElement | null) => {
          viewerRef.current = node as ModelViewerElement | null;
        },
        src: modelUrl,
        ar: "",
        "ar-modes": "scene-viewer quick-look",
        "ar-placement": "floor",
        "ar-scale": "fixed",
        "camera-controls": "",
        "touch-action": "pan-y",
        "shadow-intensity": "0.8",
        loading: "eager",
        alt: `Modelo 3D de ${dishName}`,
        style: { width: "100%", height: "320px", backgroundColor: "#f6f8f6" },
      })}
      <div className="public-dish-viewer-actions">
        <p role="status">{statusMessage}</p>
        <button
          type="button"
          onClick={launchAr}
          disabled={!modelReady || arState === "unavailable"}
        >
          {arState === "loading" ? "Preparando experiência de AR…" : "Abrir na câmera"}
        </button>
      </div>
    </section>
  );
}
