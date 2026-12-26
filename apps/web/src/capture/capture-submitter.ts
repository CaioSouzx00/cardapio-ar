import type { CaptureSessionDto } from "@cardapio/contracts";
import type { CaptureClientApi } from "./capture-client";
import type { LocalDraftPhoto } from "./draft-storage";

export async function submitCaptureToServer(input: {
  dishId: string;
  photos: Record<string, LocalDraftPhoto>;
  captureApi: CaptureClientApi;
  onSessionReady: (captureId: string) => void;
  onProgress: (current: number, total: number) => void;
}): Promise<CaptureSessionDto> {
  const session = await input.captureApi.createOrResumeServerCapture(input.dishId);
  input.onSessionReady(session.id);

  for (const remotePhoto of session.photos) {
    if (!input.photos[remotePhoto.slotKey]) {
      await input.captureApi.deleteCapturePhotoSlot(input.dishId, session.id, remotePhoto.slotKey);
    }
  }

  const localEntries = Object.values(input.photos);
  for (const [index, localPhoto] of localEntries.entries()) {
    input.onProgress(index + 1, localEntries.length);
    await input.captureApi.uploadCapturePhotoSlot({
      dishId: input.dishId,
      captureId: session.id,
      slotKey: localPhoto.slotKey,
      blob: localPhoto.blob,
      metadata: localPhoto.metadata,
    });
  }

  return input.captureApi.submitServerCapture(input.dishId, session.id);
}
