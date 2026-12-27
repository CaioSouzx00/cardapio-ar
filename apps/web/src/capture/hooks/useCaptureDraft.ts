import React from "react";
import type { CaptureSessionDto } from "@cardapio/contracts";
import type { CaptureClientApi } from "../services/capture-client";
import { nextPendingSlotKey } from "../services/capture-helpers";
import type { CaptureDraftStore, LocalDraftPhoto } from "../services/draft-storage";

export function useCaptureDraft(
  dishId: string,
  draftStore: CaptureDraftStore,
  captureApi: CaptureClientApi,
  initialSlotKey: string,
) {
  const [photos, setPhotos] = React.useState<Record<string, LocalDraftPhoto>>({});
  const [checklistConfirmed, setChecklistConfirmed] = React.useState(false);
  const [activeSlotKey, setActiveSlotKey] = React.useState(initialSlotKey);
  const [serverCaptureId, setServerCaptureId] = React.useState<string | null>(null);
  const [submittedHistory, setSubmittedHistory] = React.useState<CaptureSessionDto[]>([]);
  const [resumedNotice, setResumedNotice] = React.useState(false);
  const [draftLoaded, setDraftLoaded] = React.useState(false);
  const [thumbnailUrls, setThumbnailUrls] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    const nextUrls: Record<string, string> = {};
    for (const [slotKey, photo] of Object.entries(photos)) {
      if (typeof URL.createObjectURL === "function")
        nextUrls[slotKey] = URL.createObjectURL(photo.blob);
    }
    setThumbnailUrls(nextUrls);
    return () => {
      if (typeof URL.revokeObjectURL === "function") {
        for (const url of Object.values(nextUrls)) URL.revokeObjectURL(url);
      }
    };
  }, [photos]);

  React.useEffect(() => {
    let active = true;
    void Promise.all([
      draftStore.load(dishId),
      captureApi.listDishCaptures(dishId).catch(() => [] as CaptureSessionDto[]),
    ]).then(([draft, history]) => {
      if (!active) return;
      if (draft && Object.keys(draft.photos).length > 0) {
        setPhotos(draft.photos);
        setChecklistConfirmed(draft.checklistConfirmed);
        setServerCaptureId(draft.serverCaptureId);
        setActiveSlotKey(draft.activeSlotKey ?? nextPendingSlotKey(draft.photos));
        setResumedNotice(true);
      }
      setSubmittedHistory(history.filter((entry) => entry.status === "submitted"));
      setDraftLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [dishId, draftStore, captureApi]);

  React.useEffect(() => {
    if (!draftLoaded) return;
    if (Object.keys(photos).length === 0 && !checklistConfirmed && !serverCaptureId) return;
    void draftStore.save({
      dishId,
      serverCaptureId,
      checklistConfirmed,
      activeSlotKey,
      photos,
      updatedAt: new Date().toISOString(),
    });
  }, [draftLoaded, dishId, serverCaptureId, checklistConfirmed, activeSlotKey, photos, draftStore]);

  return {
    photos,
    setPhotos,
    checklistConfirmed,
    setChecklistConfirmed,
    activeSlotKey,
    setActiveSlotKey,
    serverCaptureId,
    setServerCaptureId,
    submittedHistory,
    setSubmittedHistory,
    resumedNotice,
    setResumedNotice,
    thumbnailUrls,
  };
}
