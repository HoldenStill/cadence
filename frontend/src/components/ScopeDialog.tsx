import { useRef } from "react";
import { X } from "lucide-react";
import type { RecurrenceScope } from "../types";
import { useModalA11y } from "../utils/modalA11y";

interface ScopeDialogProps {
  actionLabel: string;
  onSelect: (scope: RecurrenceScope) => void;
  onClose: () => void;
}

export function ScopeDialog({ actionLabel, onSelect, onClose }: ScopeDialogProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Recurring event scope"
      >
        <div className="modal-header">
          <span>{actionLabel} recurring event</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <button type="button" className="btn" style={{ justifyContent: "flex-start" }} onClick={() => onSelect("single")}>
            This event only
          </button>
          <button type="button" className="btn" style={{ justifyContent: "flex-start" }} onClick={() => onSelect("following")}>
            This and following events
          </button>
          <button type="button" className="btn" style={{ justifyContent: "flex-start" }} onClick={() => onSelect("all")}>
            All events in series
          </button>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
