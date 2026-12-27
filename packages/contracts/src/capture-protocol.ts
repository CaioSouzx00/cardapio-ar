export const CAPTURE_PROTOCOL_VERSION = "v1" as const;

export const captureAngleGroups = ["ring_low", "ring_high", "top"] as const;
export type CaptureAngleGroup = (typeof captureAngleGroups)[number];

export const allowedCaptureMimeTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedCaptureMimeType = (typeof allowedCaptureMimeTypes)[number];

export type CaptureAngleGroupSpec = {
  readonly group: CaptureAngleGroup;
  readonly label: string;
  readonly shortLabel: string;
  readonly elevationGuide: string;
  readonly elevationDeg: number;
  readonly minPhotos: number;
  readonly maxPhotos: number;
  readonly angleStepDeg: number;
};

export const CAPTURE_PROTOCOL_RULES = {
  version: CAPTURE_PROTOCOL_VERSION,
  minTotalPhotos: 20,
  maxTotalPhotos: 36,
  minShortSidePx: 720,
  minLongSidePx: 1280,
  recommendedWidthPx: 1920,
  recommendedHeightPx: 1080,
  maxPhotoByteSize: 15 * 1024 * 1024,
  allowedMimeTypes: allowedCaptureMimeTypes,
  groups: {
    ring_low: {
      group: "ring_low",
      label: "Volta baixa (altura do prato)",
      shortLabel: "Volta baixa",
      elevationGuide: "Mantenha o celular inclinado a cerca de 40° ao redor de todo o prato.",
      elevationDeg: 40,
      minPhotos: 12,
      maxPhotos: 20,
      angleStepDeg: 30,
    },
    ring_high: {
      group: "ring_high",
      label: "Volta elevada (ângulo médio-alto)",
      shortLabel: "Volta elevada",
      elevationGuide: "Suba o celular para cerca de 65° e dê outra volta completa.",
      elevationDeg: 65,
      minPhotos: 6,
      maxPhotos: 12,
      angleStepDeg: 60,
    },
    top: {
      group: "top",
      label: "Cobertura superior (topo)",
      shortLabel: "Topo",
      elevationGuide: "Aponte a câmera de cima (90°) cobrindo todo o centro do prato.",
      elevationDeg: 90,
      minPhotos: 2,
      maxPhotos: 4,
      angleStepDeg: 180,
    },
  },
} as const satisfies {
  version: typeof CAPTURE_PROTOCOL_VERSION;
  minTotalPhotos: number;
  maxTotalPhotos: number;
  minShortSidePx: number;
  minLongSidePx: number;
  recommendedWidthPx: number;
  recommendedHeightPx: number;
  maxPhotoByteSize: number;
  allowedMimeTypes: readonly AllowedCaptureMimeType[];
  groups: Record<CaptureAngleGroup, CaptureAngleGroupSpec>;
};

export type CaptureSlotSpec = {
  readonly slotKey: string;
  readonly angleGroup: CaptureAngleGroup;
  readonly slotIndex: number;
  readonly targetAngleDeg: number;
  readonly required: boolean;
  readonly label: string;
};

export function formatCaptureSlotKey(angleGroup: CaptureAngleGroup, slotIndex: number): string {
  return `${angleGroup}_${String(slotIndex).padStart(2, "0")}`;
}

export const CAPTURE_REQUIRED_SLOTS: readonly CaptureSlotSpec[] = captureAngleGroups.flatMap(
  (group) => {
    const spec = CAPTURE_PROTOCOL_RULES.groups[group];
    return Array.from({ length: spec.minPhotos }, (_, idx) => {
      const index = idx + 1;
      const targetAngleDeg = (idx * spec.angleStepDeg) % 360;
      const label =
        group === "top"
          ? `Topo ${index}/${spec.minPhotos}`
          : `${spec.shortLabel} · ${targetAngleDeg}° (${index}/${spec.minPhotos})`;
      return {
        slotKey: formatCaptureSlotKey(group, index),
        angleGroup: group,
        slotIndex: index,
        targetAngleDeg,
        required: true,
        label,
      };
    });
  },
);

const REQUIRED_SLOT_KEYS = new Set(CAPTURE_REQUIRED_SLOTS.map((slot) => slot.slotKey));

export function isResolutionSufficient(width: number, height: number): boolean {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return false;
  return (
    Math.min(width, height) >= CAPTURE_PROTOCOL_RULES.minShortSidePx &&
    Math.max(width, height) >= CAPTURE_PROTOCOL_RULES.minLongSidePx
  );
}

export type CaptureGroupProgress = { captured: number; required: number; missingSlots: string[] };

export type CaptureValidationResult = {
  complete: boolean;
  totalCaptured: number;
  minTotalPhotos: number;
  maxTotalPhotos: number;
  missingRequiredSlots: string[];
  invalidResolutionSlots: string[];
  exceedsMaxPhotos: boolean;
  groupProgress: Record<CaptureAngleGroup, CaptureGroupProgress>;
};

export function evaluateCaptureProtocol(
  photos: ReadonlyArray<{
    slotKey: string;
    angleGroup: CaptureAngleGroup;
    width: number;
    height: number;
  }>,
): CaptureValidationResult {
  const uniqueBySlot = new Map(photos.map((photo) => [photo.slotKey, photo]));
  const invalidResolutionSlots: string[] = [];
  const validRequiredByGroup: Record<CaptureAngleGroup, Set<string>> = {
    ring_low: new Set(),
    ring_high: new Set(),
    top: new Set(),
  };
  const validTotalByGroup: Record<CaptureAngleGroup, number> = {
    ring_low: 0,
    ring_high: 0,
    top: 0,
  };

  for (const photo of uniqueBySlot.values()) {
    if (!isResolutionSufficient(photo.width, photo.height)) {
      invalidResolutionSlots.push(photo.slotKey);
      continue;
    }
    validTotalByGroup[photo.angleGroup] += 1;
    if (REQUIRED_SLOT_KEYS.has(photo.slotKey)) {
      validRequiredByGroup[photo.angleGroup].add(photo.slotKey);
    }
  }

  const missingByGroup: Record<CaptureAngleGroup, string[]> = {
    ring_low: [],
    ring_high: [],
    top: [],
  };
  const missingRequiredSlots: string[] = [];
  for (const slot of CAPTURE_REQUIRED_SLOTS) {
    if (!validRequiredByGroup[slot.angleGroup].has(slot.slotKey)) {
      missingRequiredSlots.push(slot.slotKey);
      missingByGroup[slot.angleGroup].push(slot.slotKey);
    }
  }

  const totalCaptured = uniqueBySlot.size;
  const exceedsMaxPhotos = totalCaptured > CAPTURE_PROTOCOL_RULES.maxTotalPhotos;
  const validTotalCount =
    validTotalByGroup.ring_low + validTotalByGroup.ring_high + validTotalByGroup.top;

  return {
    complete:
      !exceedsMaxPhotos &&
      invalidResolutionSlots.length === 0 &&
      missingRequiredSlots.length === 0 &&
      validTotalCount >= CAPTURE_PROTOCOL_RULES.minTotalPhotos,
    totalCaptured,
    minTotalPhotos: CAPTURE_PROTOCOL_RULES.minTotalPhotos,
    maxTotalPhotos: CAPTURE_PROTOCOL_RULES.maxTotalPhotos,
    missingRequiredSlots,
    invalidResolutionSlots,
    exceedsMaxPhotos,
    groupProgress: {
      ring_low: {
        captured: validTotalByGroup.ring_low,
        required: CAPTURE_PROTOCOL_RULES.groups.ring_low.minPhotos,
        missingSlots: missingByGroup.ring_low,
      },
      ring_high: {
        captured: validTotalByGroup.ring_high,
        required: CAPTURE_PROTOCOL_RULES.groups.ring_high.minPhotos,
        missingSlots: missingByGroup.ring_high,
      },
      top: {
        captured: validTotalByGroup.top,
        required: CAPTURE_PROTOCOL_RULES.groups.top.minPhotos,
        missingSlots: missingByGroup.top,
      },
    },
  };
}
