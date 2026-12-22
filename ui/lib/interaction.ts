// Shared interaction utility classes — the Linear/Vercel "premium
// click feel" expressed as Tailwind class strings so every clickable
// surface in MATRIX uses the same vocabulary.
//
// Three primitives:
//   pressableTile — large surfaces (project tiles, finding cards,
//                   knowledge results). Lifts on hover, scales on
//                   press, sharper border on hover.
//   pressableRow  — table rows + list items. Background-tint on
//                   hover + active. No scale (avoids janky tables).
//   pressableChip — small clickable chips/buttons (sidebar entries,
//                   topbar chips). Subtle scale-down on press.
//
// All three share the project's `--ease-snap` + `--dur-fast` tokens
// declared in `ui/index.css`. Apply via cn() so callers can extend.

/** Tile-sized surface: project card, template card, finding card. */
export const pressableTile =
  "cursor-pointer transition-[transform,border-color,background-color,box-shadow] " +
  "duration-150 ease-out " +
  "hover:border-status-purple/40 hover:shadow-md hover:-translate-y-px " +
  "active:translate-y-0 active:scale-[0.985]";

/** Row in a table or list — no scale (would jitter neighbouring rows). */
export const pressableRow =
  "cursor-pointer transition-colors duration-150 ease-out " +
  "hover:bg-secondary/40 active:bg-secondary/70";

/** Small clickable: sidebar entry, topbar chip, dropdown button. */
export const pressableChip =
  "cursor-pointer transition-[transform,background-color,box-shadow] duration-100 ease-out " +
  "active:scale-[0.94]";
