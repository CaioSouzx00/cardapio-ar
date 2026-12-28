import React from "react";
import type { DishProcessingStatusDto } from "@cardapio/contracts";
import {
  buildProcessingPollSignature,
  isActiveJobStatus,
  listDishProcessingStatuses,
  reprocessCapture,
} from "../../capture";
import { getErrorMessage } from "../../shared/api/client";
import { useModeratePolling } from "../../shared/hooks/useModeratePolling";

type UseDishProcessingStatusesOptions = {
  pollingEnabled: boolean;
  onError: (message: string) => void;
};

export function useDishProcessingStatuses({
  pollingEnabled,
  onError,
}: UseDishProcessingStatusesOptions) {
  const [processingStatuses, setProcessingStatuses] = React.useState<
    Record<string, DishProcessingStatusDto>
  >({});
  const [reprocessingDishId, setReprocessingDishId] = React.useState<string | null>(null);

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

  const activeEntries = React.useMemo(
    () =>
      Object.values(processingStatuses).filter((entry) => isActiveJobStatus(entry.processingJob)),
    [processingStatuses],
  );

  const pollSignature = React.useMemo(
    () =>
      buildProcessingPollSignature(
        activeEntries.map((entry) => ({
          key: entry.dishId,
          job: entry.processingJob!,
        })),
      ),
    [activeEntries],
  );

  useModeratePolling({
    enabled: pollingEnabled && activeEntries.length > 0,
    signature: pollSignature,
    onPoll: loadProcessingStatuses,
  });

  const reprocessDish = React.useCallback(
    async (dishId: string, captureId: string) => {
      if (reprocessingDishId === dishId) return;
      onError("");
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
        onError(getErrorMessage(cause, "Não foi possível reenviar o processamento."));
      } finally {
        setReprocessingDishId(null);
      }
    },
    [onError, reprocessingDishId],
  );

  return {
    processingStatuses,
    reprocessingDishId,
    loadProcessingStatuses,
    reprocessDish,
  };
}
