import React, { Suspense } from "react";
import type { DishDto } from "@cardapio/contracts";

const DishCaptureFlow = React.lazy(() =>
  import("../capture").then((module) => ({ default: module.DishCaptureFlow })),
);

type CaptureRouteViewProps = {
  dish: DishDto | undefined;
  onBackToDashboard: () => void;
  onBackAfterCapture: () => void;
};

export function CaptureRouteView({
  dish,
  onBackToDashboard,
  onBackAfterCapture,
}: CaptureRouteViewProps) {
  if (!dish) {
    return (
      <main className="capture-shell">
        <p>Carregando prato ou prato não encontrado.</p>
        <button type="button" className="secondary" onClick={onBackToDashboard}>
          Voltar ao painel
        </button>
      </main>
    );
  }

  return (
    <Suspense
      fallback={
        <main className="capture-shell">
          <p>Carregando fluxo de captura…</p>
        </main>
      }
    >
      <DishCaptureFlow dish={dish} onBack={onBackAfterCapture} />
    </Suspense>
  );
}
