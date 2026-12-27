import React from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

type ModelPreviewViewerProps = {
  downloadUrl: string;
  dishLabel?: string;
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
}: ModelPreviewViewerProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = React.useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = React.useState("");

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const abortController = new AbortController();
    let frameId = 0;
    let disposed = false;
    let renderer: THREE.WebGLRenderer | null = null;
    let controls: OrbitControls | null = null;
    let loadedRoot: THREE.Object3D | null = null;

    async function mountScene() {
      if (!container) return;
      try {
        setStatus("loading");
        setErrorMessage("");

        const response = await fetch(downloadUrl, {
          credentials: "same-origin",
          signal: abortController.signal,
        });
        if (!response.ok) {
          throw new Error("Não foi possível carregar o arquivo GLB.");
        }
        const buffer = await response.arrayBuffer();
        if (disposed) return;

        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        const width = container.clientWidth || 320;
        const height = 260;
        renderer.setSize(width, height);
        container.innerHTML = "";
        container.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0xf6f8f6);
        scene.add(new THREE.HemisphereLight(0xffffff, 0xb8c0b8, 1.4));
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
        keyLight.position.set(1.5, 2.5, 1.5);
        scene.add(keyLight);

        const camera = new THREE.PerspectiveCamera(40, width / height, 0.01, 20);
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.target.set(0, 0.05, 0);

        const loader = new GLTFLoader();
        await MeshoptDecoder.ready;
        loader.setMeshoptDecoder(MeshoptDecoder);

        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          loader.parse(buffer, "", resolve, (err) => {
            reject(err instanceof Error ? err : new Error("Falha ao decodificar GLB."));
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
        controls.target.copy(center);
        camera.position.set(
          center.x + maxDim * 1.4,
          center.y + maxDim * 1.1,
          center.z + maxDim * 1.4,
        );
        camera.lookAt(center);
        controls.update();

        setStatus("ready");

        const activeRenderer = renderer;
        const activeControls = controls;
        const renderLoop = () => {
          if (disposed) return;
          activeControls.update();
          activeRenderer.render(scene, camera);
          frameId = window.requestAnimationFrame(renderLoop);
        };
        renderLoop();
      } catch (error) {
        if (disposed || abortController.signal.aborted) return;
        setStatus("error");
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Não foi possível abrir o modelo 3D neste navegador.",
        );
      }
    }

    void mountScene();

    return () => {
      disposed = true;
      abortController.abort();
      if (frameId) window.cancelAnimationFrame(frameId);
      controls?.dispose();
      if (loadedRoot) disposeObjectTree(loadedRoot);
      renderer?.dispose();
      if (container) container.innerHTML = "";
    };
  }, [downloadUrl]);

  return (
    <div className="model-viewer-panel" role="region" aria-label={dishLabel}>
      {status === "loading" && <p className="job-status-meta">Carregando prévia 3D…</p>}
      {status === "error" && (
        <p className="job-status-error" role="alert">
          {errorMessage}
        </p>
      )}
      <div ref={containerRef} className="model-viewer-canvas" />
    </div>
  );
}
