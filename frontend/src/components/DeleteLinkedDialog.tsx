import { useRef } from "react";
import { X } from "lucide-react";
import { useModalA11y } from "../utils/modalA11y";

interface DeleteLinkedDialogProps {
  kind: "event" | "task";
  title: string;
  linkedCount: number;
  onConfirm: (deleteLinked: boolean) => void;
  onClose: () => void;
}

export function DeleteLinkedDialog({
  kind,
  title,
  linkedCount,
  onConfirm,
  onClose,
}: DeleteLinkedDialogProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);
  const isEvent = kind === "event";
  const noun = isEvent ? (linkedCount === 1 ? "task" : "tasks") : linkedCount === 1 ? "event" : "events";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Delete linked item"
      >
        <div className="modal-header">
          <span>Delete {kind}</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div>
            <strong>{title}</strong> is linked to {linkedCount} {noun}.
          </div>
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
            {isEvent
              ? "Do you want to remove just the calendar block or also delete the linked task(s)?"
              : "You can keep the calendar block as history (default) or remove it too."}
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onConfirm(false)}>
            {isEvent ? "Delete event only" : "Delete task only (keep event)"}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => onConfirm(true)}>
            Delete both
          </button>
        </div>
      </div>
    </div>
  );
}
