import type {
  AllowedCaptureMimeType,
  CaptureAngleGroup,
  CaptureOrientation,
  CaptureSource,
  CaptureStatus,
  CAPTURE_PROTOCOL_VERSION,
} from "@cardapio/contracts";
import type { DishCapture, DishCapturePhoto } from "../domain/capture.js";

export type CaptureRow = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  created_by_user_id: string;
  status: CaptureStatus;
  protocol_version: typeof CAPTURE_PROTOCOL_VERSION;
  submitted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type PhotoRow = {
  id: string;
  capture_id: string;
  restaurant_id: string;
  dish_id: string;
  slot_key: string;
  angle_group: CaptureAngleGroup;
  slot_index: number;
  target_angle_deg: number;
  storage_key: string;
  sha256_hex: string;
  mime_type: AllowedCaptureMimeType;
  byte_size: number;
  width: number;
  height: number;
  orientation: CaptureOrientation;
  capture_source: CaptureSource;
  location_metadata_stripped: boolean;
  captured_at: Date;
  created_at: Date;
  updated_at: Date;
};

export const CAPTURE_COLUMNS =
  "id, restaurant_id, dish_id, created_by_user_id, status, protocol_version, submitted_at, created_at, updated_at";

export const PHOTO_COLUMNS =
  "id, capture_id, restaurant_id, dish_id, slot_key, angle_group, slot_index, target_angle_deg, storage_key, sha256_hex, mime_type, byte_size, width, height, orientation, capture_source, location_metadata_stripped, captured_at, created_at, updated_at";

export function mapPhotoRow(row: PhotoRow): DishCapturePhoto {
  return {
    id: row.id,
    captureId: row.capture_id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    slotKey: row.slot_key,
    angleGroup: row.angle_group,
    slotIndex: row.slot_index,
    targetAngleDeg: row.target_angle_deg,
    storageKey: row.storage_key,
    sha256Hex: row.sha256_hex,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    width: row.width,
    height: row.height,
    orientation: row.orientation,
    captureSource: row.capture_source,
    locationMetadataStripped: row.location_metadata_stripped,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCaptureRow(row: CaptureRow, photos: DishCapturePhoto[]): DishCapture {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    dishId: row.dish_id,
    createdByUserId: row.created_by_user_id,
    status: row.status,
    protocolVersion: row.protocol_version,
    submittedAt: row.submitted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    photos,
  };
}
