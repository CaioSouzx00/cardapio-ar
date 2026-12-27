import React from "react";
import type { CaptureSessionDto } from "@cardapio/contracts";
import type { CaptureClientApi } from "../services/capture-client";
import { nextPendingSlotKey } from "../services/capture-helpers";
import type { CaptureDraftStore, LocalDraftPhoto } from "../services/draft-storage";

type CachedObjectUrl = { blob: Blob; url: string };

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
  const urlCacheRef = React.useRef<Map<string, CachedObjectUrl>>(new Map());

  React.useEffect(() => {
    const canCreate = typeof URL.createObjectURL === "function";
    const canRevoke = typeof URL.revokeObjectURL === "function";
    const cache = urlCacheRef.current;

    if (!canCreate) {
      setThumbnailUrls({});
      return;
    }

    const nextUrls: Record<string, string> = {};
    const activeKeys = new Set<string>();

    for (const [slotKey, photo] of Object.entries(photos)) {
      activeKeys.add(slotKey);
      const cached = cache.get(slotKey);
      if (cached && cached.blob === photo.blob) {
        nextUrls[slotKey] = cached.url;
      } else {
        if (cached && canRevoke) URL.revokeObjectURL(cached.url);
        const url = URL.createObjectURL(photo.blob);
        cache.set(slotKey, { blob: photo.blob, url });
        nextUrls[slotKey] = url;
      }
    }

    for (const [slotKey, cached] of cache.entries()) {
      if (!activeKeys.has(slotKey)) {
        if (canRevoke) URL.revokeObjectURL(cached.url);
        cache.delete(slotKey);
      }
    }

    setThumbnailUrls(nextUrls);
  }, [photos]);

  React.useEffect(() => {
    const cache = urlCacheRef.current;
    return () => {
      if (typeof URL.revokeObjectURL === "function") {
        for (const cached of cache.values()) URL.revokeObjectURL(cached.url);
      }
      cache.clear();
    };
  }, []);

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
