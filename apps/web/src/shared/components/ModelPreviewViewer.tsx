import React from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  classifyHttpStatusFailure,
  classifyViewerException,
  createViewerFailure,
  detectViewer3dSupport,
  inspectGlbPayload,
  ViewerTypedError,
  type ViewerFailureInfo,
} from "./model-viewer-failure";

const MODEL_FETCH_TIMEOUT_MS = 12_000;
const GL_OUT_OF_MEMORY = 0x0505;

type ModelPreviewViewerProps = {
  downloadUrl: string;
  dishLabel?: string;
  credentials?: RequestCredentials;
  fallback2dUrl?: string | null;
  fallback2dAlt?: string;
  onFailure?: (failure: ViewerFailureInfo) => void;
};

type ViewerCameraController = {
  rotateAzimuth: (deltaRadians: number) => void;
  zoomBy: (scaleFactor: number) => void;
  resetView: () => void;
  setAutoRotate: (enabled: boolean) => void;
};

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry?.dispose();
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        if (!material) continue;
        const stdMat = material as THREE.MeshStandardMaterial;
        stdMat.map?.dispose();
        stdMat.normalMap?.dispose();
        stdMat.roughnessMap?.dispose();
        material.dispose();
      }
    }
  });
}

export function ModelPreviewViewer({
  downloadUrl,
  dishLabel = "Modelo 3D do prato",
  credentials = "same-origin",
  fallback2dUrl = null,
  fallback2dAlt = "",
  onFailure,
}: ModelPreviewViewerProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const controllerRef = React.useRef<ViewerCameraController | null>(null);
  const autoRotateRef = React.useRef(false);
  const onFailureRef = React.useRef(onFailure);
  const [status, setStatus] = React.useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = React.useState("");
  const [autoRotate, setAutoRotate] = React.useState(false);

  React.useEffect(() => {
    onFailureRef.current = onFailure;
  }, [onFailure]);

  React.useEffect(() => {
    autoRotateRef.current = autoRotate;
    controllerRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const abortController = new AbortController();
    let frameId = 0;
    let timeoutId = 0;
    let timedOut = false;
    let disposed = false;
    let failureReported = false;
    let renderer: THREE.WebGLRenderer | null = null;
    let controls: OrbitControls | null = null;
    let loadedRoot: THREE.Object3D | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let contextLostElement: HTMLCanvasElement | null = null;

    function reportFailure(failure: ViewerFailureInfo): void {
      if (disposed || failureReported) return;
      failureReported = true;
      if (frameId) {
        window.cancelAnimationFrame(frameId);
        frameId = 0;
      }
      controllerRef.current = null;
      setStatus("error");
      setErrorMessage(failure.message);
      onFailureRef.current?.(failure);
    }

    const onContextLost = (event: Event) => {
      event.preventDefault();
      reportFailure(createViewerFailure("out_of_memory"));
    };

    async function mountScene() {
      if (!container) return;
      try {
        setStatus("loading");
        setErrorMessage("");
        controllerRef.current = null;

        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          throw new ViewerTypedError("offline");
        }
        if (!detectViewer3dSupport()) {
          throw new ViewerTypedError("unsupported_device");
        }

        timeoutId = window.setTimeout(() => {
          timedOut = true;
          abortController.abort();
        }, MODEL_FETCH_TIMEOUT_MS);

        const response = await fetch(downloadUrl, {
          credentials,
          signal: abortController.signal,
        });
        window.clearTimeout(timeoutId);
        timeoutId = 0;

        if (!response.ok) {
          throw new ViewerTypedError(classifyHttpStatusFailure(response.status));
        }

        let buffer: ArrayBuffer;
        try {
          buffer = await response.arrayBuffer();
        } catch (bufferError) {
          if (bufferError instanceof RangeError) {
            throw new ViewerTypedError("out_of_memory");
          }
          throw bufferError;
        }
        if (disposed) return;

        const payloadIssue = inspectGlbPayload(buffer, response.headers.get("Content-Type"));
        if (payloadIssue !== null) {
          throw new ViewerTypedError(payloadIssue);
        }

        try {
          renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: true,
            powerPreference: "low-power",
          });
        } catch {
          throw new ViewerTypedError("unsupported_device");
        }

        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        const width = container.clientWidth || 320;
        const height = 280;
        renderer.setSize(width, height);
        container.innerHTML = "";
        container.appendChild(renderer.domElement);
        contextLostElement = renderer.domElement;
        contextLostElement.addEventListener("webglcontextlost", onContextLost, false);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0xf6f8f6);
        scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c0b8, 1.4));
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
        keyLight.position.set(1.5, 2.5, 1.5);
        scene.add(keyLight);

        const camera = new THREE.PerspectiveCamera(40, width / height, 0.01, 40);
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.enableRotate = true;
        controls.enableZoom = true;
        controls.autoRotateSpeed = 2.0;
        controls.target.set(0, 0.05, 0);

        const loader = new GLTFLoader();
        await MeshoptDecoder.ready;
        loader.setMeshoptDecoder(MeshoptDecoder);

        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          loader.parse(buffer, "", resolve, (err) => {
            const category = classifyViewerException(err);
            reject(new ViewerTypedError(category === "runtime_error" ? "model_corrupt" : category));
          });
        });

        if (disposed) {
          disposeObjectTree(gltf.scene);
          return;
        }

        loadedRoot = gltf.scene;
        scene.add(loadedRoot);

        const box = new THREE.Box3().setFromObject(loadedRoot);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 0.1);
        const defaultPosition = new THREE.Vector3(
          center.x + maxDim * 1.4,
          center.y + maxDim * 1.1,
          center.z + maxDim * 1.4,
        );
        const minDistance = Math.max(0.05, maxDim * 0.5);
        const maxDistance = Math.max(1.5, maxDim * 6);

        controls.minDistance = minDistance;
        controls.maxDistance = maxDistance;
        controls.target.copy(center);
        camera.position.copy(defaultPosition);
        camera.lookAt(center);
        controls.update();

        const activeControls = controls;
        const activeRenderer = renderer;

        activeRenderer.render(scene, camera);
        const gl = activeRenderer.getContext();
        if (typeof gl?.getError === "function" && gl.getError() === GL_OUT_OF_MEMORY) {
          throw new ViewerTypedError("out_of_memory");
        }

        controllerRef.current = {
          rotateAzimuth(deltaRadians: number) {
            const offset = camera.position.clone().sub(activeControls.target);
            offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), deltaRadians);
            camera.position.copy(activeControls.target).add(offset);
            camera.lookAt(activeControls.target);
            activeControls.update();
          },
          zoomBy(scaleFactor: number) {
            const offset = camera.position.clone().sub(activeControls.target);
            const currentDistance = Math.max(offset.length(), 0.001);
            const nextDistance = Math.min(
              maxDistance,
              Math.max(minDistance, currentDistance * scaleFactor),
            );
            offset.setLength(nextDistance);
            camera.position.copy(activeControls.target).add(offset);
            activeControls.update();
          },
          resetView() {
            activeControls.target.copy(center);
            camera.position.copy(defaultPosition);
            camera.lookAt(center);
            activeControls.update();
          },
          setAutoRotate(enabled: boolean) {
            activeControls.autoRotate = enabled;
          },
        };
        controllerRef.current.setAutoRotate(autoRotateRef.current);

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver((entries) => {
            const nextWidth = entries[0]?.contentRect.width;
            if (!nextWidth || nextWidth <= 0 || disposed) return;
            camera.aspect = nextWidth / height;
            camera.updateProjectionMatrix();
            activeRenderer.setSize(nextWidth, height);
          });
          resizeObserver.observe(container);
        }

        setStatus("ready");

        const renderLoop = () => {
          if (disposed || failureReported) return;
          activeControls.update();
          activeRenderer.render(scene, camera);
          frameId = window.requestAnimationFrame(renderLoop);
        };
        renderLoop();
      } catch (error) {
        if (timeoutId) {
          window.clearTimeout(timeoutId);
          timeoutId = 0;
        }
        if (disposed || (abortController.signal.aborted && !timedOut)) return;
        const category = timedOut
          ? typeof navigator !== "undefined" && navigator.onLine === false
            ? "offline"
            : "network_error"
          : classifyViewerException(error);
        reportFailure(createViewerFailure(category));
      }
    }

    void mountScene();

    return () => {
      disposed = true;
      if (timeoutId) window.clearTimeout(timeoutId);
      abortController.abort();
      controllerRef.current = null;
      resizeObserver?.disconnect();
      if (frameId) window.cancelAnimationFrame(frameId);
      if (contextLostElement) {
        contextLostElement.removeEventListener("webglcontextlost", onContextLost, false);
      }
      controls?.dispose();
      if (loadedRoot) disposeObjectTree(loadedRoot);
      if (renderer) {
        if (typeof renderer.forceContextLoss === "function") {
          renderer.forceContextLoss();
        }
        renderer.dispose();
      }
      if (container) container.innerHTML = "";
    };
  }, [downloadUrl, credentials]);

  return (
    <div className="model-viewer-panel" role="region" aria-label={dishLabel}>
      {status === "loading" && <p className="job-status-meta">Carregando prévia 3D…</p>}
      {status === "error" && (
        <div className="model-viewer-error">
          <p className="job-status-error" role="alert">
            {errorMessage}
          </p>
          {fallback2dUrl && (
            <img
              className="model-viewer-fallback-img"
              src={fallback2dUrl}
              alt={fallback2dAlt || dishLabel}
            />
          )}
        </div>
      )}
      <div ref={containerRef} className="model-viewer-canvas" />
      <div
        className="model-viewer-controls"
        role="toolbar"
        aria-label="Controles de rotação e zoom"
      >
        <button
          type="button"
          className="secondary"
          disabled={status !== "ready"}
          onClick={() => controllerRef.current?.rotateAzimuth(-Math.PI / 8)}
        >
          Girar esquerda
        </button>
        <button
          type="button"
          className="secondary"
          disabled={status !== "ready"}
          onClick={() => controllerRef.current?.rotateAzimuth(Math.PI / 8)}
        >
          Girar direita
        </button>
        <button
          type="button"
          className="secondary"
          disabled={status !== "ready"}
          onClick={() => controllerRef.current?.zoomBy(0.8)}
        >
          Aproximar (+)
        </button>
        <button
          type="button"
          className="secondary"
          disabled={status !== "ready"}
          onClick={() => controllerRef.current?.zoomBy(1.25)}
        >
          Afastar (-)
        </button>
        <button
          type="button"
          className="secondary"
          aria-pressed={autoRotate}
          disabled={status !== "ready"}
          onClick={() => setAutoRotate((prev) => !prev)}
        >
          {autoRotate ? "Pausar giro" : "Girar automático"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={status !== "ready"}
          onClick={() => {
            setAutoRotate(false);
            controllerRef.current?.resetView();
          }}
        >
          Resetar vista
        </button>
      </div>
      <p className="model-viewer-hint">
        Arraste para girar o prato · Role ou use os botões para zoom.
      </p>
    </div>
  );
}
