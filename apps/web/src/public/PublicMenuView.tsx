import React, { Suspense } from "react";
import type { DishCategory, PublicDishDto } from "@cardapio/contracts";
import { api, requestJson } from "../shared/api/client";

const ModelPreviewViewer = React.lazy(() =>
  import("../shared/components/ModelPreviewViewer").then((module) => ({
    default: module.ModelPreviewViewer,
  })),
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

function DishCover({ src, name, eager }: { src: string; name: string; eager: boolean }) {
  const [failed, setFailed] = React.useState(false);
  if (failed) {
    return (
      <div className="menu-cover-fallback" role="img" aria-label={`Foto indisponível: ${name}`}>
        <span aria-hidden="true">🍽</span>
        <small>Foto indisponível</small>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      width="640"
      height="480"
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

export function PublicMenuView({ token }: { token: string }) {
  const [data, setData] = React.useState<{
    restaurantName: string;
    tableName: string;
    dishes: PublicDishDto[];
  } | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [open3dDishId, setOpen3dDishId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    void requestJson<{
      restaurantName: string;
      tableName: string;
      dishes: PublicDishDto[];
    }>(
      api.public.tables[":token"].$get(
        { param: { token } },
        { init: { signal: controller.signal, credentials: "omit" } },
      ),
    )
      .then((payload) => setData(payload))
      .catch(() => setFailed(true))
      .finally(() => window.clearTimeout(timeout));
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [token]);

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
                  const is3dOpen = open3dDishId === d.id && d.publishedModel !== null;
                  return (
                    <article className="menu-item" key={d.id}>
                      {d.coverImageUrl && (
                        <DishCover src={d.coverImageUrl} name={d.name} eager={index === 0} />
                      )}
                      <div>
                        <h3>{d.name}</h3>
                        {d.description && <p>{d.description}</p>}
                        <strong>{money(d.priceCents)}</strong>
                        {d.publishedModel && (
                          <div className="menu-item-3d-actions">
                            <button
                              type="button"
                              className="secondary"
                              aria-expanded={is3dOpen}
                              onClick={() => setOpen3dDishId(is3dOpen ? null : d.id)}
                            >
                              {is3dOpen ? "Fechar visualização 3D" : "Ver em 3D"}
                            </button>
                          </div>
                        )}
                      </div>
                      {is3dOpen && d.publishedModel && (
                        <div className="menu-item-3d-panel">
                          <Suspense
                            fallback={<p className="job-status-meta">Carregando modelo 3D…</p>}
                          >
                            <ModelPreviewViewer
                              downloadUrl={d.publishedModel.url}
                              dishLabel={`Visualização 3D de ${d.name}`}
                              credentials="omit"
                              fallback2dUrl={d.coverImageUrl}
                              fallback2dAlt={d.name}
                            />
                          </Suspense>
                        </div>
                      )}
                    </article>
                  );
                })}
            </section>
          ))}
        </>
      )}
    </main>
  );
}
