import React from "react";
import type { DishModelOverviewDto, ModelRejectionNextAction } from "@cardapio/contracts";
import { getErrorMessage } from "../../shared/api/client";
import {
  getDishModels,
  publishDishModel,
  rejectDishModel,
  unpublishDishModel,
} from "./model-client";

type UseModelReviewOptions = {
  onError: (message: string) => void;
  onChanged: () => Promise<void>;
};

export function useModelReview({ onError, onChanged }: UseModelReviewOptions) {
  const [modelOverviews, setModelOverviews] = React.useState<Record<string, DishModelOverviewDto>>(
    {},
  );
  const [loadingReviewDishId, setLoadingReviewDishId] = React.useState<string | null>(null);
  const [modelActionBusyDishId, setModelActionBusyDishId] = React.useState<string | null>(null);
  const [reviewingDishId, setReviewingDishId] = React.useState<string | null>(null);

  const loadDishModelOverview = React.useCallback(
    async (dishId: string) => {
      setLoadingReviewDishId(dishId);
      try {
        const overview = await getDishModels(dishId);
        setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
      } catch (cause) {
        onError(getErrorMessage(cause, "Não foi possível carregar as versões do modelo 3D."));
      } finally {
        setLoadingReviewDishId((current) => (current === dishId ? null : current));
      }
    },
    [onError],
  );

  const reviewModel = React.useCallback(
    async (dishId: string | null) => {
      setReviewingDishId(dishId);
      if (dishId) {
        await loadDishModelOverview(dishId);
      }
    },
    [loadDishModelOverview],
  );

  const runModelAction = React.useCallback(
    async (dishId: string, action: () => Promise<DishModelOverviewDto>, fallback: string) => {
      if (modelActionBusyDishId === dishId) return;
      onError("");
      setModelActionBusyDishId(dishId);
      try {
        const overview = await action();
        setModelOverviews((prev) => ({ ...prev, [dishId]: overview }));
        await onChanged();
      } catch (cause) {
        onError(getErrorMessage(cause, fallback));
      } finally {
        setModelActionBusyDishId(null);
      }
    },
    [modelActionBusyDishId, onChanged, onError],
  );

  const publishModel = React.useCallback(
    (dishId: string, artifactId: string) =>
      runModelAction(
        dishId,
        () => publishDishModel(dishId, artifactId),
        "Não foi possível publicar o modelo 3D.",
      ),
    [runModelAction],
  );

  const unpublishModel = React.useCallback(
    (dishId: string) =>
      runModelAction(
        dishId,
        () => unpublishDishModel(dishId),
        "Não foi possível despublicar o modelo 3D.",
      ),
    [runModelAction],
  );

  const rejectModel = React.useCallback(
    (dishId: string, artifactId: string, reason: string, nextAction: ModelRejectionNextAction) =>
      runModelAction(
        dishId,
        () => rejectDishModel(dishId, artifactId, { reason, nextAction }),
        "Não foi possível registrar a rejeição do modelo.",
      ),
    [runModelAction],
  );

  return {
    modelOverviews,
    loadingReviewDishId,
    modelActionBusyDishId,
    reviewingDishId,
    setReviewingDishId,
    reviewModel,
    publishModel,
    unpublishModel,
    rejectModel,
  };
}
