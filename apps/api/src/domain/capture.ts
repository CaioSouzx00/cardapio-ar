import type {
  AllowedCaptureMimeType,
  CaptureAngleGroup,
  CaptureOrientation,
  CaptureSource,
  CaptureStatus,
  CaptureValidationResult,
  CAPTURE_PROTOCOL_VERSION,
} from "@cardapio/contracts";

export type DishCapturePhoto = {
  id: string;
  captureId: string;
  restaurantId: string;
  dishId: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  slotIndex: number;
  targetAngleDeg: number;
  storageKey: string;
  sha256Hex: string;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  locationMetadataStripped: boolean;
  capturedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type DishCapture = {
  id: string;
  restaurantId: string;
  dishId: string;
  createdByUserId: string;
  status: CaptureStatus;
  protocolVersion: typeof CAPTURE_PROTOCOL_VERSION;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  photos: DishCapturePhoto[];
};

export type UpsertCapturePhotoRecord = {
  restaurantId: string;
  dishId: string;
  captureId: string;
  slotKey: string;
  angleGroup: CaptureAngleGroup;
  slotIndex: number;
  targetAngleDeg: number;
  storageKey: string;
  sha256Hex: string;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  captureSource: CaptureSource;
  locationMetadataStripped: boolean;
  capturedAt: Date;
};

export type UpsertPhotoResult =
  | { kind: "saved"; capture: DishCapture; replacedStorageKey: string | null }
  | { kind: "not_found" }
  | { kind: "locked" }
  | { kind: "limit_exceeded" };

export type DeletePhotoResult =
  | { kind: "deleted"; capture: DishCapture; deletedStorageKey: string }
  | { kind: "not_found" }
  | { kind: "locked" };

export type SubmitCaptureResult =
  | { kind: "submitted"; capture: DishCapture }
  | { kind: "not_found" }
  | { kind: "already_submitted" }
  | { kind: "incomplete"; validation: CaptureValidationResult };

export interface CaptureRepository {
  dishExists(restaurantId: string, dishId: string): Promise<boolean>;
  listByDish(restaurantId: string, dishId: string): Promise<DishCapture[]>;
  findById(restaurantId: string, dishId: string, captureId: string): Promise<DishCapture | null>;
  createOrResumeDraft(
    restaurantId: string,
    dishId: string,
    userId: string,
  ): Promise<DishCapture | null>;
  upsertDraftPhoto(input: UpsertCapturePhotoRecord): Promise<UpsertPhotoResult>;
  deleteDraftPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    slotKey: string,
  ): Promise<DeletePhotoResult>;
  submitCapture(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<SubmitCaptureResult>;
  findPhoto(
    restaurantId: string,
    dishId: string,
    captureId: string,
    photoId: string,
  ): Promise<DishCapturePhoto | null>;
}

export interface PhotoStorage {
  save(storageKey: string, content: Buffer): Promise<void>;
  read(storageKey: string): Promise<Buffer | null>;
  remove(storageKey: string): Promise<void>;
}

export class CaptureDomainError extends Error {
  constructor(
    public readonly code:
      | "dish_not_found"
      | "capture_not_found"
      | "capture_locked"
      | "capture_incomplete"
      | "invalid_image"
      | "insufficient_resolution"
      | "photo_too_large"
      | "slot_limit_exceeded"
      | "slot_mismatch",
    message: string,
    public readonly validation?: CaptureValidationResult,
  ) {
    super(message);
    this.name = "CaptureDomainError";
  }
}
