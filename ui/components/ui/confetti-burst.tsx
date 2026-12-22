// Confetti burst — pure CSS, no library. ~30 colored squares fly
// outward from the trigger point and fade. Used to celebrate
// successful deployments / connection tests.
//
// Mount when you want it to fire; unmount after `durationMs` (the
// caller usually uses a setTimeout to flip a boolean off). The
// component is `position: absolute` and pointer-events: none, so it
// overlays the surface without intercepting clicks.

import { useMemo } from "react";

const PALETTE = ["#a855f7", "#06b6d4", "#22c55e", "#f59e0b", "#ef4444", "#ec4899"];


interface ConfettiBurstProps {
  /** Each piece picks a random angle, but the spread is biased upward
   *  so the burst feels celebratory rather than a sprinkler. */
  pieces?: number;
  durationMs?: number;
}

export function ConfettiBurst({ pieces = 32, durationMs = 1400 }: ConfettiBurstProps) {
  // Pre-compute each piece's angle / distance / color / rotation once —
  // we DON'T want React re-randomising on every parent render.
  // useMemo with [] deps locks the values for this mount's lifetime.
  const items = useMemo(() => {
    return Array.from({ length: pieces }, (_, i) => {
      // Angle biased upward: -45° to -135° in radians.
      const deg = -45 - Math.random() * 90;
      const rad = (deg * Math.PI) / 180;
      const dist = 60 + Math.random() * 90;
      return {
        i,
        tx: Math.cos(rad) * dist,
        ty: Math.sin(rad) * dist,
        rot: -180 + Math.random() * 360,
        color: PALETTE[i % PALETTE.length],
        size: 4 + Math.random() * 4,
        delay: Math.random() * 80,
      };
    });
  }, [pieces]);

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-visible z-50"
      aria-hidden
    >
      <style>{`
        @keyframes confetti-fly {
          0%   { transform: translate(0, 0) rotate(0deg); opacity: 1; }
          70%  { opacity: 1; }
          100% { transform: translate(var(--tx), var(--ty)) rotate(var(--rot)); opacity: 0; }
        }
        .confetti-piece {
          position: absolute;
          left: 50%;
          top: 50%;
          border-radius: 2px;
          animation: confetti-fly ${durationMs}ms cubic-bezier(.2,.6,.4,1) forwards;
        }
      `}</style>
      {items.map((p) => (
        <span
          key={p.i}
          className="confetti-piece"
          style={{
            width: `${p.size}px`,
            height: `${p.size * (0.6 + Math.random() * 0.6)}px`,
            background: p.color,
            // CSS custom properties feed the keyframe at runtime.
            ["--tx" as string]: `${p.tx}px`,
            ["--ty" as string]: `${p.ty}px`,
            ["--rot" as string]: `${p.rot}deg`,
            animationDelay: `${p.delay}ms`,
          }}
        />
      ))}
    </div>
  );
}
