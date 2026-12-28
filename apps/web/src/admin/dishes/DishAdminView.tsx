import React from "react";
import {
  dishCategories,
  type DishCategory,
  type DishDto,
  type DishInput,
  type DishModelOverviewDto,
  type DishProcessingStatusDto,
  type ModelRejectionNextAction,
  type TableDto,
} from "@cardapio/contracts";
import {
  formatProcessingDuration,
  formatProcessingTimestamp,
} from "../../shared/format/processing-time";
import { ModelReviewPanel } from "./ModelReviewPanel";
import { TableAdminSection } from "../tables/TableAdminSection";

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

function publicMenuAnalyticsExportUrl(): string {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const query = new URLSearchParams({ from, to });
  return `/api/admin/analytics/public-menu.csv?${query.toString()}`;
}

type DishAdminViewProps = {
  userEmail: string;
  dishes: DishDto[];
  tables: TableDto[];
  processingStatuses?: Readonly<Record<string, DishProcessingStatusDto>>;
  modelOverviews?: Readonly<Record<string, DishModelOverviewDto>>;
  loadingReviewDishId?: string | null;
  modelActionBusyDishId?: string | null;
  reprocessingDishId?: string | null;
  reviewingDishId?: string | null;
  tableName: string;
  draft: DishInput;
  editing: string | null;
  error: string;
  busy: boolean;
  onChangeTableName: (name: string) => void;
  onAddTable: (event: React.FormEvent<HTMLFormElement>) => void;
  onToggleTableActive: (id: string, active: boolean) => void;
  onRotateTable: (id: string) => void;
  onChangeDraft: (next: DishInput) => void;
  onSaveDish: (event: React.FormEvent<HTMLFormElement>) => void;
  onEditDish: (dish: DishDto) => void;
  onCancelEdit: () => void;
  onDeactivateDish: (id: string) => void;
  onOpenCapture: (id: string) => void;
  onReprocessDish?: (dishId: string, captureId: string) => void;
  onReviewModel?: (dishId: string | null) => void;
  onPublishModel?: (dishId: string, artifactId: string) => void;
  onUnpublishModel?: (dishId: string) => void;
  onRejectModel?: (
    dishId: string,
    artifactId: string,
    reason: string,
    nextAction: ModelRejectionNextAction,
  ) => void;
  onLogout: () => void;
};

export function DishAdminView({
  userEmail,
  dishes,
  tables,
  processingStatuses = {},
  modelOverviews = {},
  loadingReviewDishId = null,
  modelActionBusyDishId = null,
  reprocessingDishId = null,
  reviewingDishId = null,
  tableName,
  draft,
  editing,
  error,
  busy,
  onChangeTableName,
  onAddTable,
  onToggleTableActive,
  onRotateTable,
  onChangeDraft,
  onSaveDish,
  onEditDish,
  onCancelEdit,
  onDeactivateDish,
  onOpenCapture,
  onReprocessDish,
  onReviewModel,
  onPublishModel,
  onUnpublishModel,
  onRejectModel,
  onLogout,
}: DishAdminViewProps) {
  return (
    <main className="dashboard">
      <header>
        <div>
          <p className="eyebrow">Painel administrativo</p>
          <h1>Pratos e mesas</h1>
          <p>Gerencie o cardápio · {userEmail}</p>
        </div>
        <button type="button" className="secondary" onClick={onLogout} disabled={busy}>
          Sair
        </button>
        <a className="analytics-export-link" href={publicMenuAnalyticsExportUrl()}>
          Baixar uso do cardápio (30 dias, CSV)
        </a>
      </header>
      <TableAdminSection
        tables={tables}
        tableName={tableName}
        onChangeTableName={onChangeTableName}
        onAddTable={onAddTable}
        onToggleActive={onToggleTableActive}
        onRotate={onRotateTable}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="dish-layout">
        <form onSubmit={onSaveDish}>
          <h2>{editing ? "Editar prato" : "Novo prato"}</h2>
          <label htmlFor="name">Nome</label>
          <input
            id="name"
            required
            maxLength={120}
            value={draft.name}
            onChange={(e) => onChangeDraft({ ...draft, name: e.target.value })}
          />
          <label htmlFor="description">Descrição</label>
          <textarea
            id="description"
            maxLength={2000}
            rows={4}
            value={draft.description}
            onChange={(e) => onChangeDraft({ ...draft, description: e.target.value })}
          />
          <label htmlFor="price">Preço (R$)</label>
          <input
            id="price"
            type="number"
            min="0"
            max="1000000"
            step="0.01"
            required
            value={(draft.priceCents / 100).toFixed(2)}
            onChange={(e) =>
              onChangeDraft({ ...draft, priceCents: Math.round(Number(e.target.value) * 100) })
            }
          />
          <label htmlFor="category">Categoria</label>
          <select
            id="category"
            value={draft.category}
            onChange={(e) => onChangeDraft({ ...draft, category: e.target.value as DishCategory })}
          >
            {dishCategories.map((category) => (
              <option key={category} value={category}>
                {categoryNames[category]}
              </option>
            ))}
          </select>
          <label htmlFor="image">URL da imagem de capa</label>
          <input
            id="image"
            type="url"
            maxLength={2048}
            value={draft.coverImageUrl ?? ""}
            onChange={(e) => onChangeDraft({ ...draft, coverImageUrl: e.target.value || null })}
          />
          <div className="actions">
            <button type="submit" disabled={busy}>
              {editing ? "Salvar alterações" : "Criar prato"}
            </button>
            {editing && (
              <button type="button" className="secondary" onClick={onCancelEdit}>
                Cancelar
              </button>
            )}
          </div>
        </form>
        <section>
          <h2>Todos os pratos</h2>
          {dishes.length === 0 ? (
            <p>Nenhum prato cadastrado.</p>
          ) : (
            <ul className="dish-list">
              {dishes.map((dish) => {
                const dishStatus = processingStatuses[dish.id];
                const job = dishStatus?.processingJob ?? null;
                const isActiveJob =
                  job !== null && (job.status === "queued" || job.status === "processing");
                const isReviewOpen = reviewingDishId === dish.id;
                const canReviewModel =
                  Boolean(job?.modelArtifact) ||
                  dish.publishedModelArtifactId !== null ||
                  Boolean(modelOverviews[dish.id]?.artifacts.length);
                const durationLabel = job ? formatProcessingDuration(job.durationMs) : null;
                const startedAtLabel = job ? formatProcessingTimestamp(job.startedAt) : null;
                const finishedAtLabel = job ? formatProcessingTimestamp(job.finishedAt) : null;

                return (
                  <li key={dish.id}>
                    {dish.coverImageUrl && <img src={dish.coverImageUrl} alt="" />}
                    <div className="dish-info">
                      <strong>{dish.name}</strong>
                      <span>
                        {categoryNames[dish.category]} · {money(dish.priceCents)}
                        {!dish.active && " · Desativado"}
                      </span>
                      <span
                        className={
                          dish.publishedModelArtifactId
                            ? "dish-3d-badge published"
                            : "dish-3d-badge fallback"
                        }
                      >
                        {dish.publishedModelArtifactId
                          ? `3D publicado (v${dish.publishedModelVersion ?? "?"})`
                          : "Somente 2D no cardápio"}
                      </span>
                      <small>{dish.description}</small>
                    </div>

                    {job && (
                      <div
                        className={`dish-job-summary status-${job.status}`}
                        role="status"
                        aria-live="polite"
                        data-job-id={job.id}
                      >
                        <div className="job-status-header">
                          <span className={`job-status-badge status-${job.status}`}>
                            {job.statusLabel}
                          </span>
                          {durationLabel && (
                            <span className="job-status-duration">Duração: {durationLabel}</span>
                          )}
                        </div>
                        <p className="job-status-message">{job.statusMessage}</p>

                        {isActiveJob && (
                          <div className="job-progress-box">
                            {job.currentStageLabel && (
                              <p className="job-status-meta">
                                <strong>Etapa:</strong> {job.currentStageLabel}
                              </p>
                            )}
                            {job.status === "processing" && job.progressPercent !== null ? (
                              <div className="job-real-progress">
                                <div className="job-real-progress-head">
                                  <span>Progresso reportado</span>
                                  <strong>{job.progressPercent}%</strong>
                                </div>
                                <progress max={100} value={job.progressPercent} />
                              </div>
                            ) : (
                              <p className="job-status-meta">
                                Sem percentual informado pelo worker nesta etapa.
                              </p>
                            )}
                          </div>
                        )}

                        {(startedAtLabel || finishedAtLabel) && (
                          <p className="job-status-meta">
                            {startedAtLabel ? `Início: ${startedAtLabel}` : ""}
                            {startedAtLabel && finishedAtLabel ? " · " : ""}
                            {finishedAtLabel ? `Término: ${finishedAtLabel}` : ""}
                          </p>
                        )}

                        {job.status === "failed" && (
                          <div className="job-failure-box">
                            {job.failureReason && (
                              <p className="job-status-error" role="alert">
                                Motivo da falha: {job.failureReason}
                              </p>
                            )}
                            {job.nextStepMessage && (
                              <p className="job-status-next-step">{job.nextStepMessage}</p>
                            )}
                          </div>
                        )}

                        <div className="job-status-actions">
                          {canReviewModel && onReviewModel && (
                            <button
                              type="button"
                              onClick={() => onReviewModel(isReviewOpen ? null : dish.id)}
                            >
                              {isReviewOpen ? "Fechar revisão 3D" : "Revisar modelo 3D"}
                            </button>
                          )}
                          {job.status === "failed" &&
                            dishStatus?.latestCaptureId &&
                            onReprocessDish && (
                              <button
                                type="button"
                                className={
                                  job.nextAction === "retry_processing" ? undefined : "secondary"
                                }
                                disabled={reprocessingDishId === dish.id}
                                onClick={() =>
                                  onReprocessDish(dish.id, dishStatus.latestCaptureId!)
                                }
                              >
                                {reprocessingDishId === dish.id
                                  ? "Reenviando…"
                                  : "Tentar novamente"}
                              </button>
                            )}
                          {job.status === "failed" && (
                            <button
                              type="button"
                              className={
                                job.nextAction === "retake_capture" ? undefined : "secondary"
                              }
                              onClick={() => onOpenCapture(dish.id)}
                            >
                              Refazer captura
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {!job && canReviewModel && onReviewModel && (
                      <div className="dish-actions">
                        <button
                          type="button"
                          onClick={() => onReviewModel(isReviewOpen ? null : dish.id)}
                        >
                          {isReviewOpen ? "Fechar revisão 3D" : "Revisar modelo 3D"}
                        </button>
                      </div>
                    )}

                    {isReviewOpen && (
                      <ModelReviewPanel
                        dishId={dish.id}
                        dishName={dish.name}
                        hasCoverImage={Boolean(dish.coverImageUrl)}
                        overview={modelOverviews[dish.id] ?? null}
                        loading={loadingReviewDishId === dish.id}
                        busy={modelActionBusyDishId === dish.id}
                        fallbackArtifact={job?.modelArtifact ?? null}
                        onPublish={(targetDishId, artifactId) =>
                          onPublishModel?.(targetDishId, artifactId)
                        }
                        onUnpublish={(targetDishId) => onUnpublishModel?.(targetDishId)}
                        onReject={(targetDishId, artifactId, reason, nextAction) =>
                          onRejectModel?.(targetDishId, artifactId, reason, nextAction)
                        }
                        onOpenCapture={onOpenCapture}
                      />
                    )}

                    <div className="dish-actions">
                      <button type="button" onClick={() => onOpenCapture(dish.id)}>
                        Capturar 3D
                      </button>
                      <button className="secondary" type="button" onClick={() => onEditDish(dish)}>
                        Editar
                      </button>
                      {dish.active && (
                        <button
                          className="danger"
                          type="button"
                          disabled={busy}
                          onClick={() => onDeactivateDish(dish.id)}
                        >
                          Desativar
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </section>
    </main>
  );
}
