import {
  capturePhotoMetadataSchema,
  type CapturePhotoMetadataInput,
  type CaptureProcessingJobDto,
  type CaptureSessionDto,
  type DishProcessingStatusDto,
} from "@cardapio/contracts";
import { api, ApiError, jsonInit, requestJson } from "../../shared/api/client";

export { ApiError as CaptureApiError };

export function listDishCaptures(dishId: string): Promise<CaptureSessionDto[]> {
  return requestJson(api.admin.dishes[":id"].captures.$get({ param: { id: dishId } }));
}

export function createOrResumeServerCapture(dishId: string): Promise<CaptureSessionDto> {
  return requestJson(
    api.admin.dishes[":id"].captures.$post(
      { param: { id: dishId } },
      jsonInit({ protocolVersion: "v1" }),
    ),
  );
}

export function uploadCapturePhotoSlot(input: {
  dishId: string;
  captureId: string;
  slotKey: string;
  blob: Blob;
  metadata: CapturePhotoMetadataInput;
}): Promise<CaptureSessionDto> {
  const parsedMetadata = capturePhotoMetadataSchema.safeParse(input.metadata);
  if (!parsedMetadata.success) {
    return Promise.reject(new ApiError("invalid_request", "Metadados da foto inválidos."));
  }

  const formData = new FormData();
  const extension =
    input.blob.type === "image/png" ? "png" : input.blob.type === "image/webp" ? "webp" : "jpg";
  formData.append("file", input.blob, `${input.slotKey}.${extension}`);
  formData.append("metadata", JSON.stringify(parsedMetadata.data));

  return requestJson(
    api.admin.dishes[":id"].captures[":captureId"].photos[":slotKey"].$put(
      {
        param: {
          id: input.dishId,
          captureId: input.captureId,
          slotKey: input.slotKey,
        },
      },
      { init: { body: formData } },
    ),
  );
}

export function deleteCapturePhotoSlot(
  dishId: string,
  captureId: string,
  slotKey: string,
): Promise<CaptureSessionDto> {
  return requestJson(
    api.admin.dishes[":id"].captures[":captureId"].photos[":slotKey"].$delete({
      param: { id: dishId, captureId, slotKey },
    }),
  );
}

export function getCaptureProcessingJob(
  dishId: string,
  captureId: string,
): Promise<CaptureProcessingJobDto> {
  return requestJson(
    api.admin.dishes[":id"].captures[":captureId"].job.$get({
      param: { id: dishId, captureId },
    }),
  );
}

export function listDishProcessingStatuses(): Promise<DishProcessingStatusDto[]> {
  return requestJson(api.admin.dishes["processing-status"].$get());
}

export function getDishProcessingStatus(dishId: string): Promise<DishProcessingStatusDto> {
  return requestJson(
    api.admin.dishes[":id"]["processing-status"].$get({
      param: { id: dishId },
    }),
  );
}

export function reprocessCapture(dishId: string, captureId: string): Promise<CaptureSessionDto> {
  return requestJson(
    api.admin.dishes[":id"].captures[":captureId"].reprocess.$post({
      param: { id: dishId, captureId },
    }),
  );
}

export function submitServerCapture(dishId: string, captureId: string): Promise<CaptureSessionDto> {
  return requestJson(
    api.admin.dishes[":id"].captures[":captureId"].submit.$post({
      param: { id: dishId, captureId },
    }),
  );
}

export type CaptureClientApi = {
  listDishCaptures: typeof listDishCaptures;
  listDishProcessingStatuses: typeof listDishProcessingStatuses;
  getDishProcessingStatus: typeof getDishProcessingStatus;
  createOrResumeServerCapture: typeof createOrResumeServerCapture;
  uploadCapturePhotoSlot: typeof uploadCapturePhotoSlot;
  deleteCapturePhotoSlot: typeof deleteCapturePhotoSlot;
  submitServerCapture: typeof submitServerCapture;
  getCaptureProcessingJob: typeof getCaptureProcessingJob;
  reprocessCapture: typeof reprocessCapture;
};

export const defaultCaptureClientApi: CaptureClientApi = {
  listDishCaptures,
  listDishProcessingStatuses,
  getDishProcessingStatus,
  createOrResumeServerCapture,
  uploadCapturePhotoSlot,
  deleteCapturePhotoSlot,
  submitServerCapture,
  getCaptureProcessingJob,
  reprocessCapture,
};
