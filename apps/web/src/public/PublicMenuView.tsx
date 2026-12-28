import React, { Suspense } from "react";
import type { DishCategory, PublicDishDto, PublicMenuResponse } from "@cardapio/contracts";
import {
  detectViewer3dSupport,
  type ViewerFailureInfo,
} from "../shared/components/model-viewer-failure";
import { ViewerErrorBoundary } from "../shared/components/ViewerErrorBoundary";
import { DishPhotoZoomModal } from "./DishPhotoZoomModal";
import {
  createPublicMenuAnalyticsEvent,
  fetchPublicMenu,
  reportPublicMenuEvent,
} from "./public-menu-client";
import { usePublicDishPrefetch } from "./usePublicDishPrefetch";
import { useViewerFallbackTelemetry } from "./useViewerFallbackTelemetry";
import { recordMediaResource, recordViewerReady } from "../shared/telemetry";

const PublicDishViewer = React.lazy(() =>
  import("./PublicDishViewer").then((module) => ({ default: module.PublicDishViewer })),
);

const categoryNames: Record<DishCategory, string> = {
  entrada: "Entrada",
  prato_principal: "Prato principal",
  sobremesa: "Sobremesa",
  bebida: "Bebida",
  acompanhamento: "Acompanhamento",
  outro: "Outro",
};

const money = (cents: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

function DishCover({
  src,
  name,
  eager,
  variant = "card",
  onOpenZoom,
}: {
  src: string | null;
  name: string;
  eager: boolean;
  variant?: "card" | "fallback";
  onOpenZoom?: (() => void) | undefined;
}) {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={
          variant === "fallback"
            ? "menu-cover-fallback menu-cover-fallback-large"
            : "menu-cover-fallback"
        }
        role="img"
        aria-label={`Foto indisponível: ${name}`}
      >
        <span aria-hidden="true">🍽</span>
        <small>Foto indisponível</small>
      </div>
    );
  }

  const image = (
    <img
      src={src}
      alt={variant === "fallback" ? `Foto 2D de ${name}` : name}
      width="640"
      height="480"
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      decoding="async"
      onLoad={() => {
        if (src) recordMediaResource(src, "image");
      }}
      onError={() => setFailed(true)}
    />
  );

  if (!onOpenZoom) {
    return image;
  }

  return (
    <button
      type="button"
      className="menu-cover-button"
      aria-label={`Ampliar foto de ${name}`}
      onClick={onOpenZoom}
    >
      {image}
      <span className="menu-cover-zoom-badge" aria-hidden="true">
        Ampliar
      </span>
    </button>
  );
}

export function PublicMenuView({ token }: { token: string }) {
  const [data, setData] = React.useState<PublicMenuResponse | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [viewerSelection, setViewerSelection] = React.useState<{
    dishId: string;
    startedAt: number;
  } | null>(null);
  const [zoomDish, setZoomDish] = React.useState<PublicDishDto | null>(null);
  const [dishFailures, setDishFailures] = React.useState<
    Readonly<Record<string, ViewerFailureInfo>>
  >({});
  const [retryCounts, setRetryCounts] = React.useState<Readonly<Record<string, number>>>({});
  const openedMenuTokenRef = React.useRef<string | null>(null);
  const currentTokenRef = React.useRef(token);
  const viewedDishIdsRef = React.useRef<Set<string>>(new Set());

  const viewerSupported = React.useMemo(() => detectViewer3dSupport(), []);
  const reportFallback = useViewerFallbackTelemetry(token);
  const prefetchDish = usePublicDishPrefetch();
  const reportEvent = React.useCallback(
    (
      eventName: "dish_viewed" | "view_3d_clicked" | "ar_started" | "ar_unavailable",
      dishId: string,
    ) => {
      const event = createPublicMenuAnalyticsEvent(eventName, { dishId });
      void reportPublicMenuEvent(token, event).catch(() => undefined);
    },
    [token],
  );
  const markDishViewed = React.useCallback(
    (dishId: string) => {
      if (viewedDishIdsRef.current.has(dishId)) return;
      viewedDishIdsRef.current.add(dishId);
      reportEvent("dish_viewed", dishId);
    },
    [reportEvent],
  );
  const handleViewerVisible = React.useCallback((durationMs: number) => {
    if (typeof performance === "undefined" || !Number.isFinite(durationMs)) return;
    const metricName = "public-menu.selection-to-visible";
    performance.clearMeasures(metricName);
    performance.measure(metricName, { duration: Math.max(0, durationMs) });
    recordViewerReady(durationMs);
  }, []);

  React.useEffect(() => {
    if (currentTokenRef.current === token) return;
    currentTokenRef.current = token;
    openedMenuTokenRef.current = null;
    viewedDishIdsRef.current.clear();
    setData(null);
    setFailed(false);
  }, [token]);

  React.useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    void fetchPublicMenu(token, controller.signal)
      .then((payload) => {
        setData(payload);
        if (openedMenuTokenRef.current !== token) {
          openedMenuTokenRef.current = token;
          const event = createPublicMenuAnalyticsEvent("menu_opened");
          void reportPublicMenuEvent(token, event).catch(() => undefined);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted || controller.signal.reason !== "unmount") {
          setFailed(true);
        }
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      controller.abort("unmount");
      window.clearTimeout(timeout);
    };
  }, [token]);

  React.useEffect(() => {
    if (!data || viewerSupported) return;
    if (data.dishes.some((dish) => dish.publishedModel !== null)) {
      reportFallback("device", "unsupported_device");
    }
  }, [data, viewerSupported, reportFallback]);

  const handleViewerFailure = React.useCallback(
    (dishId: string, failure: ViewerFailureInfo) => {
      const attempt = retryCounts[dishId] ?? 0;
      reportFallback(`${dishId}:${attempt}`, failure.category, dishId);
      setDishFailures((prev) => ({ ...prev, [dishId]: failure }));
    },
    [reportFallback, retryCounts],
  );

  function openDish3d(dishId: string): void {
    setDishFailures((prev) => {
      const existing = prev[dishId];
      if (!existing || !existing.recoverable) return prev;
      const next = { ...prev };
      delete next[dishId];
      return next;
    });
    setViewerSelection({ dishId, startedAt: performance.now() });
  }

  function retryDish3d(dishId: string): void {
    setRetryCounts((prev) => ({ ...prev, [dishId]: (prev[dishId] ?? 0) + 1 }));
    setDishFailures((prev) => {
      const next = { ...prev };
      delete next[dishId];
      return next;
    });
  }

  if (failed) {
    return (
      <main className="menu-page menu-state">
        <p className="eyebrow">Cardápio</p>
        <h1>Não foi possível abrir este cardápio</h1>
        <p>Confira sua conexão ou peça à equipe um QR Code atualizado.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Tentar novamente
        </button>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="menu-page menu-state" aria-live="polite" aria-busy="true">
        <p className="eyebrow">Cardápio</p>
        <h1>Carregando menu…</h1>
        <div className="menu-skeleton" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </main>
    );
  }

  const categories = [...new Set(data.dishes.map((d) => d.category))];
  const selectedDish = viewerSelection
    ? (data.dishes.find((dish) => dish.id === viewerSelection.dishId) ?? null)
    : null;
  const selectedDishFailure = selectedDish ? (dishFailures[selectedDish.id] ?? null) : null;
  return (
    <main className="menu-page">
      <header className="menu-header">
        <p className="eyebrow">{data.restaurantName}</p>
        <h1>{data.restaurantName}</h1>
        {data.tableName && <p>Mesa {data.tableName}</p>}
      </header>
      {data.dishes.length === 0 ? (
        <section className="menu-empty">
          <h2>Cardápio em atualização</h2>
          <p>Chame a equipe para conhecer as opções de hoje.</p>
        </section>
      ) : (
        <>
          <nav className="category-nav" aria-label="Categorias">
            {categories.map((category) => (
              <a key={category} href={`#category-${category}`}>
                {categoryNames[category]}
              </a>
            ))}
          </nav>
          {categories.map((category) => (
            <section className="menu-category" id={`category-${category}`} key={category}>
              <h2>{categoryNames[category]}</h2>
              {data.dishes
                .filter((d) => d.category === category)
                .map((d, index) => {
                  const dishFailure = dishFailures[d.id] ?? null;
                  const hasPermanentFailure = dishFailure !== null && !dishFailure.recoverable;
                  const is3dOpen = viewerSelection?.dishId === d.id && d.publishedModel !== null;
                  const reasonId = `dish-3d-reason-${d.id}`;
                  let unavailableReason: string | null = null;
                  if (d.publishedModel === null) {
                    unavailableReason = "Modelo 3D ainda não disponível para este prato.";
                  } else if (hasPermanentFailure && !is3dOpen) {
                    unavailableReason = dishFailure.message;
                  }

                  return (
                    <article className="menu-item" key={d.id}>
                      <DishCover
                        src={d.coverImageUrl}
                        name={d.name}
                        eager={index === 0}
                        onOpenZoom={
                          d.coverImageUrl
                            ? () => {
                                markDishViewed(d.id);
                                setZoomDish(d);
                              }
                            : undefined
                        }
                      />
                      <div>
                        <h3>{d.name}</h3>
                        {d.description && <p>{d.description}</p>}
                        <strong>{money(d.priceCents)}</strong>

                        <div className="menu-item-3d-actions">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => {
                              markDishViewed(d.id);
                              setZoomDish(d);
                            }}
                          >
                            Ver detalhes e foto
                          </button>
                          {d.publishedModel === null ? (
                            <button
                              type="button"
                              className="secondary"
                              disabled
                              aria-describedby={reasonId}
                            >
                              3D indisponível
                            </button>
                          ) : unavailableReason !== null ? (
                            <button
                              type="button"
                              className="secondary"
                              disabled
                              aria-describedby={reasonId}
                            >
                              Ver em 3D
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="secondary"
                              aria-expanded={is3dOpen}
                              onPointerEnter={() => prefetchDish(d)}
                              onFocus={() => prefetchDish(d)}
                              onTouchStart={() => prefetchDish(d)}
                              onClick={() => {
                                prefetchDish(d);
                                if (is3dOpen) setViewerSelection(null);
                                else {
                                  markDishViewed(d.id);
                                  reportEvent("view_3d_clicked", d.id);
                                  openDish3d(d.id);
                                }
                              }}
                            >
                              {is3dOpen ? "Fechar visualização 3D" : "Ver na mesa"}
                            </button>
                          )}
                        </div>
                        {unavailableReason && (
                          <small id={reasonId} className="menu-item-3d-reason">
                            {unavailableReason}
                          </small>
                        )}
                      </div>
                    </article>
                  );
                })}
            </section>
          ))}
          {selectedDish?.publishedModel && viewerSelection && (
            <section
              className="menu-item-3d-panel public-selected-dish-viewer"
              aria-label={`Prato selecionado: ${selectedDish.name}`}
            >
              {selectedDishFailure ? (
                <div
                  className="menu-fallback-card"
                  role="region"
                  aria-label={`Visualização 2D de ${selectedDish.name}`}
                >
                  <p className="menu-fallback-notice" role="alert">
                    {selectedDishFailure.message}
                  </p>
                  <DishCover
                    src={selectedDish.coverImageUrl}
                    name={selectedDish.name}
                    eager
                    variant="fallback"
                    onOpenZoom={
                      selectedDish.coverImageUrl ? () => setZoomDish(selectedDish) : undefined
                    }
                  />
                  <p className="menu-fallback-summary">
                    <strong>{selectedDish.name}</strong> · {money(selectedDish.priceCents)}
                  </p>
                  <div className="menu-fallback-actions">
                    <button type="button" onClick={() => setViewerSelection(null)}>
                      Voltar para visualização 2D
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setViewerSelection(null);
                        setZoomDish(selectedDish);
                      }}
                    >
                      Ampliar foto com zoom
                    </button>
                    {selectedDishFailure.recoverable && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => retryDish3d(selectedDish.id)}
                      >
                        Tentar 3D novamente
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <ViewerErrorBoundary
                  resetKey={`${selectedDish.publishedModel.url}:${retryCounts[selectedDish.id] ?? 0}`}
                  fallback={null}
                  onFailure={(failure) => handleViewerFailure(selectedDish.id, failure)}
                >
                  <Suspense fallback={<div className="menu-3d-loading">Carregando prévia 3D…</div>}>
                    <PublicDishViewer
                      modelUrl={selectedDish.publishedModel.url}
                      dishName={selectedDish.name}
                      selectionStartedAt={viewerSelection.startedAt}
                      onVisible={handleViewerVisible}
                      onFailure={(failure) => handleViewerFailure(selectedDish.id, failure)}
                      onArStarted={() => reportEvent("ar_started", selectedDish.id)}
                      onArUnavailable={() => reportEvent("ar_unavailable", selectedDish.id)}
                    />
                  </Suspense>
                </ViewerErrorBoundary>
              )}
            </section>
          )}
        </>
      )}

      {zoomDish && (
        <DishPhotoZoomModal
          dish={zoomDish}
          categoryLabel={categoryNames[zoomDish.category]}
          formattedPrice={money(zoomDish.priceCents)}
          onClose={() => setZoomDish(null)}
        />
      )}
    </main>
  );
}
