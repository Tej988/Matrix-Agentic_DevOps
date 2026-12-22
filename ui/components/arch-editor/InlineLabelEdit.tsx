// Inline label editor — G3 #13.
//
// Drop-in replacement for any read-only text label that needs to
// become editable on double-click. Press Enter (or blur) to commit;
// Esc to cancel; Tab to move on without committing.
//
// Visual: when not editing, renders the label as plain inline content
// styled via the caller's ``className``. When editing, swaps to an
// <input> of the same approximate footprint so the surrounding
// layout doesn't jump.
//
// Why a separate component (not inlined per-node):
//   • Every node renderer needed the same logic: double-click → edit
//     → commit → escape. Centralising it keeps the per-node files
//     focused on visual style.
//   • Future "F2 to rename selected node" keyboard binding routes
//     through this same path.
import { useEffect, useRef, useState } from "react";


export interface InlineLabelEditProps {
  /** Current label value. */
  value: string;
  /** Commit callback. Called with the trimmed new value when it's
   *  different from ``value``. NOT called on Esc / unchanged blur. */
  onCommit: (next: string) => void;
  /** ClassName applied to BOTH the display span and the input so the
   *  visual stays consistent in/out of edit mode. */
  className?: string;
  /** Optional placeholder when the user clears the input. */
  placeholder?: string;
  /** When true, single-click also enters edit mode (useful for
   *  small text labels like annotations). Default false — most node
   *  renderers want double-click so single-click stays "select". */
  singleClickEdit?: boolean;
  /** Tooltip title on the read-only span. */
  title?: string;
}


export function InlineLabelEdit({
  value, onCommit, className, placeholder, singleClickEdit, title,
}: InlineLabelEditProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync draft from props when the underlying value changes from
  // outside (e.g. the user used the right-panel rename field).
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  // Focus + select-all on enter-edit so a quick "double-click, type"
  // flow feels native.
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = (): void => {
    const next = draft.trim();
    if (next && next !== value) onCommit(next);
    setEditing(false);
  };
  const cancel = (): void => {
    setDraft(value);
    setEditing(false);
  };

  if (!editing) {
    return (
      <span
        className={className}
        title={title ?? "Double-click to rename"}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        onClick={singleClickEdit ? (e) => { e.stopPropagation(); setEditing(true); } : undefined}
      >
        {value}
      </span>
    );
  }

  return (
    <input
      ref={inputRef}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      // Click + drag on the input shouldn't propagate to the node's
      // drag handler — otherwise typing in a VNet name starts the
      // VNet drag.
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); cancel(); }
      }}
      // ``nodrag`` is React Flow's escape hatch — elements with this
      // class are exempt from the node's drag listener.
      className={`nodrag rounded px-1 outline-none ring-1 ring-status-purple/40 focus:ring-status-purple bg-card ${className ?? ""}`}
    />
  );
}
