import { useRef } from "react";
import { Keyboard, X } from "lucide-react";
import { useModalA11y } from "../utils/modalA11y";

interface ShortcutsModalProps {
  onClose: () => void;
}

const KEY_ROWS: [string, string][] = [
  ["1 / 2", "Switch between Calendar and Tasks"],
  ["D / 3 / W / M / A", "Day / 3-Day / Week / Month / Agenda"],
  ["T", "Jump to Today"],
  ["[ / ]", "Previous / Next period"],
  ["N", "New event"],
  ["Cmd / Ctrl + K", "Command palette (fuzzy search)"],
  ["Cmd / Ctrl + Z", "Undo last change"],
  ["Ctrl + Y / Cmd+Shift+Z", "Redo"],
  ["?", "Open this shortcuts guide"],
  ["Esc", "Close active modal, menu, or drawer"],
];

const GESTURE_ROWS: [string, string][] = [
  ["Right-click / ⋮", "Quick actions (edit, color, move, delete)"],
  ["Drag task → calendar", "Create a linked time-block event"],
  ["Drag task → task", "Nest as a subtask"],
  ["Drag task → project", "Move task to another project"],
  ["Drag item → bottom-right", "Drop to delete with Undo"],
];

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        style={{ maxWidth: 480 }}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts and gestures"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Keyboard size={16} />
            Shortcuts &amp; gestures
          </span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto", gap: 14 }}>
          <div className="shortcut-list">
            {KEY_ROWS.map(([k, desc]) => (
              <div key={k} className="shortcut-row">
                <span>{desc}</span>
                <kbd className="kbd tabular">{k}</kbd>
              </div>
            ))}
          </div>

          <div className="field">
            <span className="field-label">Mouse &amp; drag gestures</span>
            <div className="shortcut-list">
              {GESTURE_ROWS.map(([g, desc]) => (
                <div key={g} className="shortcut-row">
                  <span>{desc}</span>
                  <span className="kbd">{g}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field-label">Quick-add syntax</span>
            <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              <code>tomorrow</code> · <code>fri</code> · <code>2pm-3pm</code> · <code>~45m</code> ·{" "}
              <code>!high</code> · <code>#Project</code> · <code>@Label</code> · <code>*</code>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
