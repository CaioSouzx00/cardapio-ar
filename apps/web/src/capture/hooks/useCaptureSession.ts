import React from "react";
import {
  CAPTURE_REQUIRED_SLOTS,
  capturePhotoMetadataSchema,
  evaluateCaptureProtocol,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
} from "@cardapio/contracts";
import type { CapturedFrameResult } from "../services/camera-utils";
import {
  CaptureApiError,
  defaultCaptureClientApi,
  type CaptureClientApi,
} from "../services/capture-client";
import { describeSlot, nextPendingSlotKey } from "../services/capture-helpers";
import { submitCaptureToServer } from "../services/capture-submitter";
import type { CaptureDraftStore, LocalDraftPhoto } from "../services/draft-storage";
import { useCaptureDraft } from "./useCaptureDraft";

export type FlowStep = "prep" | "camera" | "review" | "submitted";
export type { CaptureClientApi } from "../services/capture-client";
export { defaultCaptureClientApi } from "../services/capture-client";

export type PrepChecklistState = {
  centered: boolean;
  cleanBackground: boolean;
  evenLighting: boolean;
};

const EMPTY_CHECKLIST: PrepChecklistState = {
  centered: false,
  cleanBackground: false,
  evenLighting: false,
};

const DEFAULT_JOB_POLL_MS = 3_000;

function isActiveJobStatus(job: CaptureProcessingJobDto | null): boolean {
  return job !== null && (job.status === "queued" || job.status === "processing");
}

function applyUpdatedJobs(
  sessions: CaptureSessionDto[],
  updates: ReadonlyMap<string, CaptureProcessingJobDto>,
): CaptureSessionDto[] {
  return sessions.map((session) => {
    const updated = updates.get(session.id);
    return updated ? { ...session, processingJob: updated } : session;
  });
}

export function useCaptureSession(
  dishId: string,
  draftStore: CaptureDraftStore,
  captureApi: CaptureClientApi = defaultCaptureClientApi,
  pollIntervalMs = DEFAULT_JOB_POLL_MS,
) {
  const [step, setStep] = React.useState<FlowStep>("prep");
  const [prepChecks, setPrepChecks] = React.useState<PrepChecklistState>(EMPTY_CHECKLIST);
  const [retakeReturnToReview, setRetakeReturnToReview] = React.useState(false);
  const [lastSubmitted, setLastSubmitted] = React.useState<CaptureSessionDto | null>(null);
  const [captureError, setCaptureError] = React.useState("");
  const [flashSuccess, setFlashSuccess] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<{
    current: number;
    total: number;
  } | null>(null);

  const draft = useCaptureDraft(dishId, draftStore, captureApi, CAPTURE_REQUIRED_SLOTS[0]!.slotKey);

  const activeCaptureIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const item of draft.submittedHistory) {
      if (isActiveJobStatus(item.processingJob)) ids.add(item.id);
    }
    if (lastSubmitted && isActiveJobStatus(lastSubmitted.processingJob)) {
      ids.add(lastSubmitted.id);
    }
    return [...ids];
  }, [draft.submittedHistory, lastSubmitted]);

  const refreshActiveJobs = React.useCallback(async () => {
    if (activeCaptureIds.length === 0) return;
    const entries = await Promise.all(
      activeCaptureIds.map(async (captureId) => {
        try {
          const job = await captureApi.getCaptureProcessingJob(dishId, captureId);
          return [captureId, job] as const;
        } catch {
          return null;
        }
      }),
    );
    const updates = new Map<string, CaptureProcessingJobDto>();
    for (const entry of entries) {
      if (entry) updates.set(entry[0], entry[1]);
    }
    if (updates.size === 0) return;
    draft.setSubmittedHistory((prev) => applyUpdatedJobs(prev, updates));
    setLastSubmitted((prev) => {
      if (!prev) return prev;
      const updated = updates.get(prev.id);
      return updated ? { ...prev, processingJob: updated } : prev;
    });
  }, [activeCaptureIds, captureApi, dishId, draft]);

  React.useEffect(() => {
    if (activeCaptureIds.length === 0) return;
    let active = true;
    const timer = window.setInterval(() => {
      if (!active) return;
      void refreshActiveJobs();
    }, pollIntervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeCaptureIds, pollIntervalMs, refreshActiveJobs]);

  React.useEffect(() => {
    if (draft.checklistConfirmed) {
      setPrepChecks({ centered: true, cleanBackground: true, evenLighting: true });
    }
  }, [draft.checklistConfirmed]);

  const photoList = React.useMemo(() => Object.values(draft.photos), [draft.photos]);
  const validation = React.useMemo(
    () =>
      evaluateCaptureProtocol(
        photoList.map((p) => ({
          slotKey: p.slotKey,
          angleGroup: p.metadata.angleGroup,
          width: p.width,
          height: p.height,
        })),
      ),
    [photoList],
  );

  const recordCapturedResult = React.useCallback(
    (result: CapturedFrameResult) => {
      const slot = describeSlot(draft.activeSlotKey);
      const parsed = capturePhotoMetadataSchema.safeParse({
        angleGroup: slot.angleGroup,
        slotIndex: slot.slotIndex,
        targetAngleDeg: slot.targetAngleDeg,
        capturedAt: result.capturedAt,
        captureSource: result.captureSource,
        clientWidth: result.width,
        clientHeight: result.height,
        orientation: result.orientation,
      });
      if (!parsed.success) {
        setCaptureError("Não foi possível registrar os metadados da foto.");
        return;
      }

      const nextPhoto: LocalDraftPhoto = {
        slotKey: slot.slotKey,
        blob: result.blob,
        mimeType: result.mimeType,
        byteSize: result.blob.size,
        width: result.width,
        height: result.height,
        metadata: parsed.data,
      };
      const updatedPhotos = { ...draft.photos, [slot.slotKey]: nextPhoto };
      draft.setPhotos(updatedPhotos);
      setCaptureError("");
      setFlashSuccess(`Foto salva: ${slot.label}`);

      if (retakeReturnToReview) {
        setRetakeReturnToReview(false);
        setStep("review");
        return;
      }
      draft.setActiveSlotKey(nextPendingSlotKey(updatedPhotos, slot.angleGroup));
    },
    [draft, retakeReturnToReview],
  );

  const removePhoto = React.useCallback(
    (slotKey: string) => {
      draft.setPhotos((prev) => {
        const next = { ...prev };
        delete next[slotKey];
        return next;
      });
      setFlashSuccess("");
      setCaptureError("");
    },
    [draft],
  );

  const startRetake = React.useCallback(
    (slotKey: string) => {
      draft.setActiveSlotKey(slotKey);
      setRetakeReturnToReview(true);
      setCaptureError("");
      setFlashSuccess("");
      setStep("camera");
    },
    [draft],
  );

  const discardDraft = React.useCallback(async () => {
    draft.setPhotos({});
    draft.setServerCaptureId(null);
    draft.setChecklistConfirmed(false);
    draft.setActiveSlotKey(CAPTURE_REQUIRED_SLOTS[0]!.slotKey);
    draft.setResumedNotice(false);
    setPrepChecks(EMPTY_CHECKLIST);
    setCaptureError("");
    setFlashSuccess("");
    await draftStore.remove(dishId);
    setStep("prep");
  }, [dishId, draft, draftStore]);

  const submitCapture = React.useCallback(async () => {
    if (!validation.complete || submitting) return;
    setSubmitting(true);
    setCaptureError("");
    try {
      const submitted = await submitCaptureToServer({
        dishId,
        photos: draft.photos,
        captureApi,
        onSessionReady: draft.setServerCaptureId,
        onProgress: (current, total) => setUploadProgress({ current, total }),
      });
      setLastSubmitted(submitted);
      draft.setSubmittedHistory((prev) => [submitted, ...prev]);
      draft.setPhotos({});
      draft.setServerCaptureId(null);
      draft.setResumedNotice(false);
      await draftStore.remove(dishId);
      setStep("submitted");
    } catch (error) {
      setCaptureError(
        error instanceof CaptureApiError
          ? error.message
          : "Falha de conexão durante o envio. Suas fotos continuam salvas localmente.",
      );
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  }, [validation.complete, submitting, dishId, draft, captureApi, draftStore]);

  const reprocessCapture = React.useCallback(
    async (captureId: string) => {
      setCaptureError("");
      try {
        const updated = await captureApi.reprocessCapture(dishId, captureId);
        draft.setSubmittedHistory((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        setLastSubmitted((prev) => (prev && prev.id === updated.id ? updated : prev));
      } catch (error) {
        setCaptureError(
          error instanceof CaptureApiError
            ? error.message
            : "Não foi possível solicitar o reprocessamento.",
        );
      }
    },
    [captureApi, dishId, draft],
  );

  return {
    step,
    setStep,
    photos: draft.photos,
    photoList,
    validation,
    thumbnailUrls: draft.thumbnailUrls,
    setChecklistConfirmed: draft.setChecklistConfirmed,
    prepChecks,
    setPrepChecks,
    activeSlotKey: draft.activeSlotKey,
    setActiveSlotKey: draft.setActiveSlotKey,
    retakeReturnToReview,
    setRetakeReturnToReview,
    submittedHistory: draft.submittedHistory,
    lastSubmitted,
    resumedNotice: draft.resumedNotice,
    captureError,
    setCaptureError,
    flashSuccess,
    setFlashSuccess,
    submitting,
    uploadProgress,
    recordCapturedResult,
    removePhoto,
    startRetake,
    discardDraft,
    submitCapture,
    refreshActiveJobs,
    reprocessCapture,
  };
}
