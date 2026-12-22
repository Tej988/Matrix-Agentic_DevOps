// Matrix the Cat — the platform's resident mascot. Lives in empty
// states and celebrates successful connection tests.
//
// `mood` controls the expression:
//   • idle      — blinks every few seconds, ear twitches occasionally
//   • happy     — bouncing animation, eyes squint with content (used
//                 on successful connection test)
//   • sad       — closed eyes, droopy whiskers (used when no
//                 connections are configured)
//   • working   — bouncing on the spot (used as a fun loading state)
//
// Pure SVG + CSS animations — no library, no GIF, no canvas. Light on
// the bundle. Inspired by minimalist line art (single accent color).

export type CatMood = "idle" | "happy" | "sad" | "working";

interface MatrixCatProps {
  mood?: CatMood;
  size?: number;
  /** Optional tagline rendered below the cat. */
  caption?: string;
}

export function MatrixCat({ mood = "idle", size = 96, caption }: MatrixCatProps) {
  const isHappy = mood === "happy";
  const isSad = mood === "sad";
  const isWorking = mood === "working";

  // Animation class chooses the right keyframe.
  const bounceCls =
    isHappy ? "matrix-cat-happy"
    : isWorking ? "matrix-cat-bounce"
    : "matrix-cat-idle";

  return (
    <div className="inline-flex flex-col items-center select-none">
      <style>{`
        @keyframes matrix-cat-blink { 0%, 92%, 100% { transform: scaleY(1); } 95%, 97% { transform: scaleY(0.08); } }
        @keyframes matrix-cat-tail  { 0%, 100% { transform: rotate(0deg); } 50% { transform: rotate(8deg); } }
        @keyframes matrix-cat-ear   { 0%, 88%, 100% { transform: rotate(0deg); } 92%, 96% { transform: rotate(-6deg); } }
        @keyframes matrix-cat-bounce { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
        @keyframes matrix-cat-happy { 0%, 100% { transform: translateY(0) rotate(-2deg); } 25% { transform: translateY(-6px) rotate(2deg); } 75% { transform: translateY(-2px) rotate(-1deg); } }
        @keyframes matrix-cat-purr  { 0%, 100% { opacity: 0; } 50% { opacity: 1; } }
        .matrix-cat-idle    { animation: matrix-cat-bounce 4s ease-in-out infinite; }
        .matrix-cat-happy   { animation: matrix-cat-happy 0.6s ease-in-out 2; }
        .matrix-cat-bounce  { animation: matrix-cat-bounce 0.9s ease-in-out infinite; }
        .matrix-cat-blink-eye { animation: matrix-cat-blink 5.2s ease-in-out infinite; transform-origin: center; }
        .matrix-cat-tail-anim { animation: matrix-cat-tail 2.4s ease-in-out infinite; transform-origin: 70% 80%; }
        .matrix-cat-ear-twitch { animation: matrix-cat-ear 6.8s ease-in-out infinite; transform-origin: 35% 25%; }
        .matrix-cat-purr-sparkle { animation: matrix-cat-purr 1.4s ease-in-out infinite; }
      `}</style>

      <svg
        viewBox="0 0 120 120"
        width={size}
        height={size}
        className={bounceCls}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label={`Matrix cat — ${mood}`}
      >
        {/* Tail — gentle swing for idle, hidden for sad */}
        {!isSad && (
          <path
            className="matrix-cat-tail-anim"
            d="M88 78 Q104 70 104 54 Q104 44 96 42"
          />
        )}

        {/* Body */}
        <path d="M30 80 Q30 56 60 56 Q90 56 90 80 L90 92 Q90 96 86 96 L34 96 Q30 96 30 92 Z" />

        {/* Front legs */}
        <line x1="46" y1="96" x2="46" y2="106" />
        <line x1="74" y1="96" x2="74" y2="106" />
        <path d="M40 106 Q40 110 44 110 L48 110 Q52 110 52 106" />
        <path d="M68 106 Q68 110 72 110 L76 110 Q80 110 80 106" />

        {/* Head — slightly bigger than body so the cat reads as a kitten */}
        <ellipse cx="60" cy="48" rx="24" ry="22" />

        {/* Ears — left ear twitches */}
        <path className="matrix-cat-ear-twitch" d="M40 32 L36 18 L50 30" />
        <path d="M80 32 L84 18 L70 30" />

        {/* Inner ear blush */}
        <path d="M42 28 L40 22 L46 28" opacity="0.5" />
        <path d="M78 28 L80 22 L74 28" opacity="0.5" />

        {/* Eyes — happy/sad change the shape */}
        {isHappy ? (
          // Eyes squint with content (^ ^)
          <>
            <path d="M48 48 Q52 44 56 48" />
            <path d="M64 48 Q68 44 72 48" />
          </>
        ) : isSad ? (
          // Eyes closed and downcast (- -)
          <>
            <path d="M48 50 L56 50" opacity="0.6" />
            <path d="M64 50 L72 50" opacity="0.6" />
          </>
        ) : (
          // Open eyes that blink (idle / working)
          <>
            <circle className="matrix-cat-blink-eye" cx="52" cy="48" r="2.6" fill="currentColor" stroke="none" />
            <circle className="matrix-cat-blink-eye" cx="68" cy="48" r="2.6" fill="currentColor" stroke="none" />
          </>
        )}

        {/* Nose + smile */}
        <path d="M58 56 L62 56 L60 58 Z" fill="currentColor" stroke="none" />
        {isSad ? (
          <path d="M55 64 Q60 60 65 64" />
        ) : (
          <>
            <path d="M55 62 Q58 66 60 62" />
            <path d="M65 62 Q62 66 60 62" />
          </>
        )}

        {/* Whiskers */}
        <line x1="36" y1="58" x2="48" y2="60" opacity="0.55" />
        <line x1="36" y1="64" x2="48" y2="63" opacity="0.55" />
        <line x1="84" y1="58" x2="72" y2="60" opacity="0.55" />
        <line x1="84" y1="64" x2="72" y2="63" opacity="0.55" />

        {/* Purr sparkles — only when happy */}
        {isHappy && (
          <g className="matrix-cat-purr-sparkle">
            <path d="M28 36 L26 34 M28 36 L30 34 M28 36 L28 32" />
            <path d="M92 36 L90 34 M92 36 L94 34 M92 36 L92 32" />
            <circle cx="20" cy="50" r="1.2" fill="currentColor" />
            <circle cx="100" cy="50" r="1.2" fill="currentColor" />
          </g>
        )}
      </svg>
      {caption && (
        <div className="mt-2 text-xs text-muted-foreground italic">{caption}</div>
      )}
    </div>
  );
}
