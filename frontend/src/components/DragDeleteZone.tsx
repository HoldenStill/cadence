import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { isPointInDeleteZone } from "../utils/drag";

interface DragDeleteZoneProps {
  active: boolean;
  label?: string;
  onDropDelete: (droppedId?: string) => void;
}

export function DragDeleteZone({ active, label = "Release to delete", onDropDelete }: DragDeleteZoneProps) {
  const [hovered, setHovered] = useState(false);
  const activeRef = useRef(active);
  const dragDepthRef = useRef(0);
  activeRef.current = active;

  // Also track pointer position so FullCalendar's pointer-based event dragging activates hover cleanly
  useEffect(() => {
    if (!active) {
      setHovered(false);
      dragDepthRef.current = 0;
      return;
    }
    function onPointerMove(e: PointerEvent) {
      if (!activeRef.current) return;
      setHovered(isPointInDeleteZone(e.clientX, e.clientY));
    }
    window.addEventListener("pointermove", onPointerMove);
    return () => window.removeEventListener("pointermove", onPointerMove);
  }, [active]);

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          id="cadence-drag-delete-zone"
          key="drag-delete-zone"
          className={`drag-delete-zone ${hovered ? "is-hovered" : ""}`}
          role="region"
          aria-label="Drop here to delete"
          initial={{ opacity: 0, y: 18, scale: 0.92 }}
          animate={{ opacity: 1, y: 0, scale: hovered ? 1.05 : 1 }}
          exit={{ opacity: 0, y: 14, scale: 0.92 }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
          onDragEnter={(e) => {
            e.preventDefault();
            dragDepthRef.current += 1;
            setHovered(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (!hovered) setHovered(true);
          }}
          onDragLeave={() => {
            dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
            if (dragDepthRef.current === 0) setHovered(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dragDepthRef.current = 0;
            setHovered(false);
            const raw = e.dataTransfer.getData("text/plain") || undefined;
            onDropDelete(raw);
          }}
        >
          <svg
            className="drag-trash-svg"
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {/* Hinged lid tilts gently open on hover */}
            <g className="drag-trash-lid">
              <path d="M3 6h18" />
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
            </g>
            {/* Bin body */}
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
          <span className="drag-delete-label">{hovered ? label : "Drop to delete"}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
