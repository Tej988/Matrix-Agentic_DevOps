// Brand mark for MATRIX. One SVG, three sizes, theme-aware.
//
// The wordmark + lockup are intentionally simple — a stacked gradient
// glyph with the product name beside it. Using `currentColor` for the
// text means dark/light mode adapts automatically; the glyph keeps
// the brand gradient regardless of theme so the mark stays recognisable.
//
// Used by:
//   • LoginPage (large + medium)
//   • OrgSelector (medium)
//   • Topbar (small)
//   • Document <title> favicon path (TODO — separate PNG export)
import { motion, useReducedMotion } from "framer-motion";

export interface LogoProps {
  /** Glyph size in px. The wordmark scales relative. */
  size?: number;
  /** Show the "MATRIX" wordmark next to the glyph. Default true. */
  wordmark?: boolean;
  /** Subtitle below the wordmark (e.g. "Agentic DevOps"). Off by default. */
  subtitle?: string;
  /** When true, the glyph pulses subtly to convey aliveness. Used on
   *  marketing surfaces (login hero); leave off in app chrome. */
  alive?: boolean;
  className?: string;
}

export function Logo({
  size = 32,
  wordmark = true,
  subtitle,
  alive = false,
  className,
}: LogoProps) {
  const reduced = useReducedMotion();
  return (
    <div className={"inline-flex items-center gap-3 " + (className ?? "")}>
      <motion.span
        aria-hidden
        animate={alive && !reduced ? { scale: [1, 1.04, 1] } : undefined}
        transition={alive && !reduced ? { duration: 4.2, repeat: Infinity, ease: "easeInOut" } : undefined}
        className="inline-flex"
      >
        <LogoGlyph size={size} />
      </motion.span>
      {wordmark && (
        <span className="flex flex-col leading-tight">
          <span
            className="font-semibold tracking-tight text-current"
            style={{ fontSize: Math.round(size * 0.6) }}
          >
            MATRIX
          </span>
          {subtitle && (
            <span
              className="text-current/70 tracking-wide uppercase"
              style={{ fontSize: Math.round(size * 0.3) }}
            >
              {subtitle}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

/** Just the glyph — used standalone for very small placements. */
export function LogoGlyph({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role="img"
      aria-label="MATRIX"
      className="block"
    >
      <defs>
        <linearGradient id="matrix-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#a855f7" />
          <stop offset="55%" stopColor="#7c3aed" />
          <stop offset="100%" stopColor="#2563eb" />
        </linearGradient>
        <linearGradient id="matrix-grad-soft" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#a855f7" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0.7" />
        </linearGradient>
      </defs>
      {/* Rounded square plate */}
      <rect x="2" y="2" width="36" height="36" rx="9" fill="url(#matrix-grad)" />
      {/* Inner mark — abstracted "M" formed by two stacked bars + a diagonal */}
      <path
        d="M11 28 L11 14 L16 14 L20 21 L24 14 L29 14 L29 28"
        stroke="white"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Subtle inner highlight — gives the plate dimensionality without
          a full bevel. Top-left to mid; reads as a soft light source. */}
      <path
        d="M5 5 L18 5 L5 18 Z"
        fill="white"
        fillOpacity="0.10"
      />
    </svg>
  );
}
