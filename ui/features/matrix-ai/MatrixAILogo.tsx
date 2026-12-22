// Matrix AI brand mark — a stylised round logo used across the
// launcher button, modal header, and module strip.
//
// Two concentric orbits + a central spark. Pure SVG so it scales
// crisply at any size and animates without a raster artefact.
// The orbits rotate slowly when ``animate`` is true (the launcher
// FAB uses this; the page header uses the static variant).
export interface MatrixAILogoProps {
  size?: number;
  animate?: boolean;
  className?: string;
}

export function MatrixAILogo({ size = 32, animate = false, className = "" }: MatrixAILogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <defs>
        <linearGradient id="matrix-ai-disc" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%"   stopColor="#6366F1" />
          <stop offset="50%"  stopColor="#A855F7" />
          <stop offset="100%" stopColor="#EC4899" />
        </linearGradient>
        <radialGradient id="matrix-ai-shine" cx="30%" cy="25%" r="60%">
          <stop offset="0%"   stopColor="rgba(255,255,255,0.55)" />
          <stop offset="60%"  stopColor="rgba(255,255,255,0)" />
        </radialGradient>
      </defs>

      {/* Outer disc */}
      <circle cx="24" cy="24" r="22" fill="url(#matrix-ai-disc)" />
      <circle cx="24" cy="24" r="22" fill="url(#matrix-ai-shine)" />

      {/* Tilted orbit ring 1 */}
      <g
        style={
          animate
            ? { transformOrigin: "24px 24px", animation: "matrix-orbit-1 7s linear infinite" }
            : undefined
        }
      >
        <ellipse
          cx="24" cy="24"
          rx="14" ry="6"
          stroke="rgba(255,255,255,0.85)"
          strokeWidth="1.4"
          fill="none"
          transform="rotate(-22 24 24)"
        />
        <circle cx="38" cy="20" r="1.6" fill="#fff" />
      </g>

      {/* Tilted orbit ring 2 (opposite tilt) */}
      <g
        style={
          animate
            ? { transformOrigin: "24px 24px", animation: "matrix-orbit-2 11s linear infinite" }
            : undefined
        }
      >
        <ellipse
          cx="24" cy="24"
          rx="14" ry="6"
          stroke="rgba(255,255,255,0.65)"
          strokeWidth="1"
          fill="none"
          transform="rotate(28 24 24)"
        />
        <circle cx="10" cy="28" r="1.2" fill="#fff" />
      </g>

      {/* Central spark — a soft four-point burst */}
      <g transform="translate(24 24)">
        <path
          d="M0 -7 L1.7 -1.7 L7 0 L1.7 1.7 L0 7 L-1.7 1.7 L-7 0 L-1.7 -1.7 Z"
          fill="#fff"
        />
        <circle r="1.8" fill="#fff" />
      </g>

      {/* Keyframes are inline via <style> so the component is self-contained
          and any consumer can drop it in without depending on a global CSS file. */}
      {animate && (
        <style>{`
          @keyframes matrix-orbit-1 { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
          @keyframes matrix-orbit-2 { from { transform: rotate(0deg); } to { transform: rotate(-360deg); } }
        `}</style>
      )}
    </svg>
  );
}
