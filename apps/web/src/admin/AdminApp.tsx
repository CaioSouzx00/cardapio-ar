import React from "react";
import { CaptureRouteView } from "./CaptureRouteView";
import { LoginView } from "./auth/LoginView";
import { useAdminSession } from "./auth/useAdminSession";
import { DishAdminView } from "./dishes/DishAdminView";
import { useDishes } from "./dishes/useDishes";
import { useModelReview } from "./dishes/useModelReview";
import { useDishProcessingStatuses } from "./processing/useDishProcessingStatuses";
import { useCaptureRoute } from "./routes";
import { useTables } from "./tables/useTables";

export function AdminApp() {
  const [error, setError] = React.useState("");
  const [pollingEnabled, setPollingEnabled] = React.useState(false);
  const { capturingDishId, openCapture, closeCapture, clearCapture } = useCaptureRoute();

  const dishes = useDishes(setError);
  const tables = useTables(setError);
  const processing = useDishProcessingStatuses({
    pollingEnabled: pollingEnabled && !capturingDishId,
    onError: setError,
  });
  const models = useModelReview({
    onError: setError,
    onChanged: async () => {
      await Promise.all([dishes.loadDishes(), processing.loadProcessingStatuses()]);
    },
  });

  const { loadDishes } = dishes;
  const { loadTables } = tables;
  const { loadProcessingStatuses } = processing;
  const handleAuthenticated = React.useCallback(async () => {
    setPollingEnabled(true);
    await Promise.all([loadDishes(), loadTables(), loadProcessingStatuses()]);
  }, [loadDishes, loadTables, loadProcessingStatuses]);

  const session = useAdminSession({
    capturingDishId,
    onAuthenticated: handleAuthenticated,
    onLoggedOut: () => {
      setPollingEnabled(false);
      clearCapture();
    },
    onError: setError,
  });

  if (session.view === "checking") {
    return (
      <main>
        <p>Verificando sessão…</p>
      </main>
    );
  }
  if (session.view === "anonymous") {
    return (
      <LoginView
        error={session.loginError}
        busy={session.busy}
        onSubmit={(e, creds) => void session.login(e, creds)}
      />
    );
  }
  if (capturingDishId) {
    return (
      <CaptureRouteView
        dish={dishes.dishes.find((dish) => dish.id === capturingDishId)}
        onBackToDashboard={closeCapture}
        onBackAfterCapture={() => {
          closeCapture();
          void loadProcessingStatuses();
        }}
      />
    );
  }

  return (
    <DishAdminView
      userEmail={session.user?.email ?? ""}
      dishes={dishes.dishes}
      tables={tables.tables}
      processingStatuses={processing.processingStatuses}
      modelOverviews={models.modelOverviews}
      loadingReviewDishId={models.loadingReviewDishId}
      modelActionBusyDishId={models.modelActionBusyDishId}
      reprocessingDishId={processing.reprocessingDishId}
      reviewingDishId={models.reviewingDishId}
      tableName={tables.tableName}
      draft={dishes.draft}
      editing={dishes.editing}
      error={error}
      busy={dishes.busy || session.busy}
      onChangeTableName={tables.setTableName}
      onAddTable={(e) => void tables.addTable(e)}
      onToggleTableActive={(id, active) => void tables.toggleActive(id, active)}
      onRotateTable={(id) => void tables.rotateToken(id)}
      onChangeDraft={dishes.setDraft}
      onSaveDish={(e) => void dishes.saveDish(e)}
      onEditDish={dishes.startEdit}
      onCancelEdit={dishes.cancelEdit}
      onDeactivateDish={(id) => void dishes.deactivate(id)}
      onOpenCapture={(dishId) => {
        models.setReviewingDishId(null);
        openCapture(dishId);
      }}
      onReprocessDish={(dishId, captureId) => void processing.reprocessDish(dishId, captureId)}
      onReviewModel={(dishId) => void models.reviewModel(dishId)}
      onPublishModel={(dishId, artifactId) => void models.publishModel(dishId, artifactId)}
      onUnpublishModel={(dishId) => void models.unpublishModel(dishId)}
      onRejectModel={(dishId, artifactId, reason, nextAction) =>
        void models.rejectModel(dishId, artifactId, reason, nextAction)
      }
      onLogout={() => void session.logout()}
    />
  );
}
