import React, { Suspense } from "react";
import { hc } from "hono/client";
import type { ApiType } from "@cardapio/api/client";
import {
  dishInputSchema,
  loginRequestSchema,
  type DishDto,
  type DishInput,
  type DishModelOverviewDto,
  type DishProcessingStatusDto,
  type ModelRejectionNextAction,
  type TableDto,
} from "@cardapio/contracts";
import { useModeratePolling } from "../shared/hooks/useModeratePolling";
import {
  CaptureApiError,
  getDishModels,
  listDishProcessingStatuses,
  publishDishModel,
  rejectDishModel,
  reprocessCapture,
  unpublishDishModel,
} from "../capture/services/capture-client";
import { DishAdminView } from "./dishes/DishAdminView";
import { LoginView } from "./auth/LoginView";

const DishCaptureFlow = React.lazy(() =>
  import("../capture/DishCaptureFlow").then((module) => ({ default: module.DishCaptureFlow })),
);

const api = hc<ApiType>("/api", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, { ...init, credentials: "same-origin" }),
});
type User = { email: string };
type ViewState = "checking" | "anonymous" | "authenticated";
const emptyDish: DishInput = {
  name: "",
  description: "",
  priceCents: 0,
  category: "prato_principal",
  coverImageUrl: null,
};

function parseCaptureDishIdFromPath(pathname: string): string | null {
  return /^\/admin\/dishes\/([0-9a-fA-F-]{36})\/capture\/?$/.exec(pathname)?.[1] ?? null;
}

export function AdminApp() {
  const [view, setView] = React.useState<ViewState>("checking");
  const [user, setUser] = React.useState<User | null>(null);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [totpCode, setTotpCode] = React.useState("");
  const [dishes, setDishes] = React.useState<DishDto[]>([]);
  const [tables, setTables] = React.useState<TableDto[]>([]);
  const [processingStatuses, setProcessingStatuses] = React.useState<
    Record<string, DishProcessingStatusDto>
  >({});
  const [modelOverviews, setModelOverviews] = React.useState<Record<string, DishModelOverviewDto>>(
    {},
  );
  const [loadingReviewDishId, setLoadingReviewDishId] = React.useState<string | null>(null);
  const [modelActionBusyDishId, setModelActionBusyDishId] = React.useState<string | null>(null);
  const [reprocessingDishId, setReprocessingDishId] = React.useState<string | null>(null);
  const [reviewingDishId, setReviewingDishId] = React.useState<string | null>(null);
  const [tableName, setTableName] = React.useState("");
  const [draft, setDraft] = React.useState<DishInput>(emptyDish);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [capturingDishId, setCapturingDishId] = React.useState<string | null>(() =>
    parseCaptureDishIdFromPath(window.location.pathname),
  );
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    const onPopState = () =>
      setCapturingDishId(parseCaptureDishIdFromPath(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const loadDishes = React.useCallback(async () => {
    const response = await api.admin.dishes.$get();
    if (!response.ok) throw new Error("Não foi possível carregar os pratos.");
    setDishes(await response.json());
  }, []);

  const loadTables = React.useCallback(async () => {
    const response = await api.admin.tables.$get();
    if (response.ok) setTables((await response.json()) as TableDto[]);
  }, []);

  const loadProcessingStatuses = React.useCallback(async () => {
    try {
      const list = await listDishProcessingStatuses();
      const map: Record<string, DishProcessingStatusDto> = {};
      for (const entry of list) {
        map[entry.dishId] = entry;
      }
      setProcessingStatuses(map);
    } catch {
      // Keep previous status snapshot if transient failure occurs during poll
    }
  }, []);

  const activeStatusEntries = React.useMemo(
    () =>
      Object.values(processingStatuses).filter(
        (entry) =>
          entry.processingJob !== null &&
          (entry.processingJob.status === "queued" || entry.processingJob.status === "processing"),
      ),
    [processingStatuses],
  );

  const adminPollSignature = React.useMemo(
    () =>
      activeStatusEntries
        .map((entry) => {
          const job = entry.processingJob!;
          return `${entry.dishId}:${job.id}:${job.status}:${job.currentStage ?? ""}:${job.progressPercent ?? ""}:${job.lastHeartbeatAt ?? ""}:${job.updatedAt}`;
        })
        .join("|"),
    [activeStatusEntries],
  );

  useModeratePolling({
    enabled: view === "authenticated" && !capturingDishId && activeStatusEntries.length > 0,
    signature: adminPollSignature,
    onPoll: loadProcessingStatuses,
  });

  React.useEffect(() => {
    void api.auth.session
      .$get()
      .then(async (response) => {
        if (!response.ok) throw new Error("anonymous");
        const body = (await response.json()) as { user: User };
        setUser(body.user);
        setView("authenticated");
        if (window.location.pathname === "/login") window.history.replaceState(null, "", "/admin");
        await Promise.all([loadDishes(), loadTables(), loadProcessingStatuses()]);
      })
      .catch(() => {
        setView("anonymous");
        if (window.location.pathname.startsWith("/admin"))
          window.history.replaceState(null, "", "/login");
      });
  }, [loadDishes, loadTables, loadProcessingStatuses]);

  async function login(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const parsed = loginRequestSchema.safeParse({ email, password, totpCode });
    if (!parsed.success) {
      setError("Informe e-mail, senha e o código de seis dígitos do autenticador.");
      return;
    }
    setBusy(true);
    try {
      const response = await api.auth.login.$post({ json: parsed.data });
      if (!response.ok) {
        setError(
          response.status === 429
            ? "Muitas tentativas. Aguarde 15 minutos."
            : "E-mail, senha ou código do autenticador inválidos.",
        );
        return;
      }
      const body = (await response.json()) as { user: User };
      setUser(body.user);
      setView("authenticated");
      setPassword("");
      setTotpCode("");
      window.history.replaceState(
        null,
        "",
        capturingDishId ? `/admin/dishes/${capturingDishId}/capture` : "/admin",
      );
      await Promise.all([loadDishes(), loadTables(), loadProcessingStatuses()]);
    } catch {
      setError("Não foi possível conectar. Tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  async function saveDish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const parsed = dishInputSchema.safeParse(draft);
    if (!parsed.success) {
      setError("Confira o nome, descrição, preço e imagem do prato.");
      return;
    }
    setBusy(true);
    try {
      const update = api.admin.dishes[":id"].$put as (input: {
        param: { id: string };
        json: typeof parsed.data;
      }) => Promise<Response>;
      const response = editing
        ? await update({ param: { id: editing }, json: parsed.data })
        : await api.admin.dishes.$post({ json: parsed.data });
      if (!response.ok) {
        throw new Error(
          response.status === 409
            ? "Este prato possui um conflito com dados existentes."
            : "Não foi possível salvar o prato.",
        );
      }
      setDraft(emptyDish);
      setEditing(null);
      await loadDishes();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar o prato.");
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(id: string) {
    setBusy(true);
    setError("");
    try {
      const response = await api.admin.dishes[":id"].$delete({ param: { id } });
      if (!response.ok) throw new Error("Não foi possível desativar o prato.");
      await loadDishes();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao desativar.");
    } finally {
      setBusy(false);
    }
  }

  async function addTable(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const r = await api.admin.tables.$post({ json: { name: tableName } });
    if (r.ok) {
      setTableName("");
      await loadTables();
    } else setError("Não foi possível cadastrar a mesa.");
  }

  async function tableActive(id: string, active: boolean) {
    const patchTable = api.admin.tables[":id"].active.$patch as (input: {
      param: { id: string };
      json: { active: boolean };
    }) => Promise<Response>;
    const r = await patchTable({ param: { id }, json: { active } });
    if (r.ok) await loadTables();
    else setError("Não foi possível atualizar a mesa.");
  }

  async function rotateTable(id: string) {
    const r = await api.admin.tables[":id"].rotate.$post({ param: { id } });
    if (r.ok) await loadTables();
    else setError("Não foi possível renovar o QR.");
  }

  const loadDishModelOverview = React.useCallback(async (dishId: string) => {
    setLoadingReviewDishId(dishId);
    try {
      const overview = await getDishModels(dishId);
      setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
    } catch (cause) {
      setError(
        cause instanceof CaptureApiError
          ? cause.message
          : "Não foi possível carregar as versões do modelo 3D.",
      );
    } finally {
      setLoadingReviewDishId((current) => (current === dishId ? null : current));
    }
  }, []);

  async function handleReviewModel(dishId: string | null) {
    setReviewingDishId(dishId);
    if (dishId) {
      await loadDishModelOverview(dishId);
    }
  }

  async function handlePublishModel(dishId: string, artifactId: string) {
    if (modelActionBusyDishId === dishId) return;
    setError("");
    setModelActionBusyDishId(dishId);
    try {
      const overview = await publishDishModel(dishId, artifactId);
      setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
      await Promise.all([loadDishes(), loadProcessingStatuses()]);
    } catch (cause) {
      setError(
        cause instanceof CaptureApiError ? cause.message : "Não foi possível publicar o modelo 3D.",
      );
    } finally {
      setModelActionBusyDishId(null);
    }
  }

  async function handleUnpublishModel(dishId: string) {
    if (modelActionBusyDishId === dishId) return;
    setError("");
    setModelActionBusyDishId(dishId);
    try {
      const overview = await unpublishDishModel(dishId);
      setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
      await Promise.all([loadDishes(), loadProcessingStatuses()]);
    } catch (cause) {
      setError(
        cause instanceof CaptureApiError
          ? cause.message
          : "Não foi possível despublicar o modelo 3D.",
      );
    } finally {
      setModelActionBusyDishId(null);
    }
  }

  async function handleRejectModel(
    dishId: string,
    artifactId: string,
    reason: string,
    nextAction: ModelRejectionNextAction,
  ) {
    if (modelActionBusyDishId === dishId) return;
    setError("");
    setModelActionBusyDishId(dishId);
    try {
      const overview = await rejectDishModel(dishId, artifactId, { reason, nextAction });
      setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
      await Promise.all([loadDishes(), loadProcessingStatuses()]);
    } catch (cause) {
      setError(
        cause instanceof CaptureApiError
          ? cause.message
          : "Não foi possível registrar a rejeição do modelo.",
      );
    } finally {
      setModelActionBusyDishId(null);
    }
  }

  async function handleReprocessDish(dishId: string, captureId: string) {
    if (reprocessingDishId === dishId) return;
    setError("");
    setReprocessingDishId(dishId);
    try {
      const updatedSession = await reprocessCapture(dishId, captureId);
      setProcessingStatuses((prev) => ({
        ...prev,
        [dishId]: {
          dishId,
          latestCaptureId: updatedSession.id,
          captureStatus: updatedSession.status,
          photoCount: updatedSession.photos.length,
          processingJob: updatedSession.processingJob,
        },
      }));
    } catch (cause) {
      setError(
        cause instanceof CaptureApiError
          ? cause.message
          : "Não foi possível reenviar o processamento.",
      );
    } finally {
      setReprocessingDishId(null);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await api.auth.logout.$post();
      setUser(null);
      setCapturingDishId(null);
      setView("anonymous");
      window.history.replaceState(null, "", "/login");
    } catch {
      setError("Não foi possível encerrar a sessão.");
    } finally {
      setBusy(false);
    }
  }

  if (view === "checking")
    return (
      <main>
        <p>Verificando sessão…</p>
      </main>
    );
  if (view === "anonymous") {
    return (
      <LoginView
        email={email}
        password={password}
        totpCode={totpCode}
        error={error}
        busy={busy}
        onChangeEmail={setEmail}
        onChangePassword={setPassword}
        onChangeTotpCode={setTotpCode}
        onSubmit={(e) => void login(e)}
      />
    );
  }

  if (capturingDishId) {
    const selectedDish = dishes.find((dish) => dish.id === capturingDishId);
    if (!selectedDish) {
      return (
        <main className="capture-shell">
          <p>Carregando prato ou prato não encontrado.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setCapturingDishId(null);
              window.history.pushState(null, "", "/admin");
            }}
          >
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
        <DishCaptureFlow
          dish={selectedDish}
          onBack={() => {
            setCapturingDishId(null);
            window.history.pushState(null, "", "/admin");
            void loadProcessingStatuses();
          }}
        />
      </Suspense>
    );
  }

  return (
    <DishAdminView
      userEmail={user?.email ?? ""}
      dishes={dishes}
      tables={tables}
      processingStatuses={processingStatuses}
      modelOverviews={modelOverviews}
      loadingReviewDishId={loadingReviewDishId}
      modelActionBusyDishId={modelActionBusyDishId}
      reprocessingDishId={reprocessingDishId}
      reviewingDishId={reviewingDishId}
      tableName={tableName}
      draft={draft}
      editing={editing}
      error={error}
      busy={busy}
      onChangeTableName={setTableName}
      onAddTable={(e) => void addTable(e)}
      onToggleTableActive={(id, active) => void tableActive(id, active)}
      onRotateTable={(id) => void rotateTable(id)}
      onChangeDraft={setDraft}
      onSaveDish={(e) => void saveDish(e)}
      onEditDish={(dish) => {
        setEditing(dish.id);
        setDraft({
          name: dish.name,
          description: dish.description,
          priceCents: dish.priceCents,
          category: dish.category,
          coverImageUrl: dish.coverImageUrl,
        });
      }}
      onCancelEdit={() => {
        setEditing(null);
        setDraft(emptyDish);
      }}
      onDeactivateDish={(id) => void deactivate(id)}
      onOpenCapture={(dishId) => {
        setReviewingDishId(null);
        setCapturingDishId(dishId);
        window.history.pushState(null, "", `/admin/dishes/${dishId}/capture`);
      }}
      onReprocessDish={(dishId, captureId) => void handleReprocessDish(dishId, captureId)}
      onReviewModel={(dishId) => void handleReviewModel(dishId)}
      onPublishModel={(dishId, artifactId) => void handlePublishModel(dishId, artifactId)}
      onUnpublishModel={(dishId) => void handleUnpublishModel(dishId)}
      onRejectModel={(dishId, artifactId, reason, nextAction) =>
        void handleRejectModel(dishId, artifactId, reason, nextAction)
      }
      onLogout={() => void logout()}
    />
  );
}
