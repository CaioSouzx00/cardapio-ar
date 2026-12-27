import {
  CAPTURE_PROTOCOL_RULES,
  CAPTURE_REQUIRED_SLOTS,
  formatCaptureSlotKey,
  parseCaptureSlotKey,
  type CaptureAngleGroup,
  type CaptureOrientation,
  type CaptureSlotSpec,
} from "@cardapio/contracts";
import type { LocalDraftPhoto } from "./draft-storage";

export function describeSlot(slotKey: string): CaptureSlotSpec {
  const required = CAPTURE_REQUIRED_SLOTS.find((slot) => slot.slotKey === slotKey);
  if (required) return required;
  const parsed = parseCaptureSlotKey(slotKey);
  if (!parsed) {
    return {
      slotKey,
      angleGroup: "ring_low",
      slotIndex: 1,
      targetAngleDeg: 0,
      required: false,
      label: slotKey,
    };
  }
  const groupSpec = CAPTURE_PROTOCOL_RULES.groups[parsed.angleGroup];
  const targetAngleDeg = ((parsed.slotIndex - 1) * groupSpec.angleStepDeg) % 360;
  return {
    slotKey,
    angleGroup: parsed.angleGroup,
    slotIndex: parsed.slotIndex,
    targetAngleDeg,
    required: false,
    label: `${groupSpec.shortLabel} · Extra ${parsed.slotIndex}`,
  };
}

export function nextPendingSlotKey(
  photos: Record<string, LocalDraftPhoto>,
  preferredGroup?: CaptureAngleGroup,
): string {
  const ordered = preferredGroup
    ? [
        ...CAPTURE_REQUIRED_SLOTS.filter((slot) => slot.angleGroup === preferredGroup),
        ...CAPTURE_REQUIRED_SLOTS.filter((slot) => slot.angleGroup !== preferredGroup),
      ]
    : CAPTURE_REQUIRED_SLOTS;
  const pending = ordered.find((slot) => !photos[slot.slotKey]);
  return pending ? pending.slotKey : CAPTURE_REQUIRED_SLOTS[0]!.slotKey;
}

export function nextExtraSlotKey(
  photos: Record<string, LocalDraftPhoto>,
  group: CaptureAngleGroup,
): string | null {
  const groupSpec = CAPTURE_PROTOCOL_RULES.groups[group];
  for (let index = groupSpec.minPhotos + 1; index <= groupSpec.maxPhotos; index += 1) {
    const key = formatCaptureSlotKey(group, index);
    if (!photos[key]) return key;
  }
  return null;
}

export function orientationLabel(orientation: CaptureOrientation): string {
  switch (orientation) {
    case "portrait":
      return "Retrato";
    case "landscape":
      return "Paisagem";
    case "square":
      return "Quadrada";
  }
}
