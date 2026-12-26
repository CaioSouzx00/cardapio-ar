import { CAPTURE_PROTOCOL_RULES, type CaptureSlotSpec } from "@cardapio/contracts";
import type { LocalDraftPhoto } from "../services/draft-storage";

type CaptureOverlayProps = {
  activeSlot: CaptureSlotSpec;
  groupSlots: readonly CaptureSlotSpec[];
  photos: Record<string, LocalDraftPhoto>;
  retakeMode: boolean;
};

export function CaptureOverlay({
  activeSlot,
  groupSlots,
  photos,
  retakeMode,
}: CaptureOverlayProps) {
  const groupSpec = CAPTURE_PROTOCOL_RULES.groups[activeSlot.angleGroup];
  const reticleRadiusY =
    activeSlot.angleGroup === "top" ? "92" : activeSlot.angleGroup === "ring_high" ? "70" : "52";

  return (
    <div className="capture-overlay" aria-hidden="true">
      <svg viewBox="0 0 300 300" className="overlay-svg">
        <ellipse cx="150" cy="155" rx="92" ry={reticleRadiusY} className="plate-reticle" />
        <circle cx="150" cy="155" r="126" className="orbit-ring" />
        {groupSlots.map((slot) => {
          const angleRad = ((slot.targetAngleDeg - 90) * Math.PI) / 180;
          const x = 150 + Math.cos(angleRad) * 126;
          const y = 155 + Math.sin(angleRad) * 126;
          const captured = Boolean(photos[slot.slotKey]);
          const current = slot.slotKey === activeSlot.slotKey;
          return (
            <circle
              key={slot.slotKey}
              cx={x}
              cy={y}
              r={current ? 9 : 5.5}
              className={`orbit-dot ${captured ? "captured" : ""} ${current ? "current" : ""}`}
            />
          );
        })}
      </svg>

      <div className="overlay-instruction">
        <span className="slot-badge">
          {retakeMode ? `Refazendo: ${activeSlot.label}` : activeSlot.label}
        </span>
        <p>{groupSpec.elevationGuide}</p>
      </div>
    </div>
  );
}
