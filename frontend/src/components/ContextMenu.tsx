import { useEffect, useRef } from "react";
import { motion } from "motion/react";
import { EVENT_PALETTE } from "../types";

export interface ContextMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  onSelect: () => void;
}

export interface ContextMenuColorRow {
  selectedHex: string | null;
  onSelect: (hex: string) => void;
  onClear?: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  title?: string;
  items: ContextMenuItem[];
  colorRow?: ContextMenuColorRow;
  submenuLabel?: string;
  submenuItems?: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({
  x,
  y,
  title,
  items,
  colorRow,
  submenuLabel,
  submenuItems,
  onClose,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onPointerDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const left = Math.min(x, window.innerWidth - 230);
  const top = Math.min(y, window.innerHeight - 320);

  return (
    <motion.div
      ref={ref}
      className="context-menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      transition={{ duration: 0.13, ease: [0.23, 1, 0.32, 1] }}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      {title && <div className="context-menu-title">{title}</div>}

      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`context-menu-item ${item.danger ? "danger" : ""}`}
          onClick={() => {
            item.onSelect();
            onClose();
          }}
        >
          {item.label}
        </button>
      ))}

      {colorRow && (
        <div className="context-menu-section">
          <div className="context-menu-label">Color</div>
          <div className="context-menu-swatches">
            {EVENT_PALETTE.slice(0, 7).map((c) => (
              <button
                key={c.hex}
                type="button"
                aria-label={c.name}
                title={c.name}
                className={`swatch-btn ${colorRow.selectedHex?.toUpperCase() === c.hex.toUpperCase() ? "selected" : ""}`}
                style={{ width: 18, height: 18, background: c.hex }}
                onClick={() => {
                  colorRow.onSelect(c.hex);
                  onClose();
                }}
              />
            ))}
            {colorRow.onClear && (
              <button
                type="button"
                className="btn btn-ghost"
                style={{ height: 20, padding: "0 4px", fontSize: 10.5 }}
                onClick={() => {
                  colorRow.onClear?.();
                  onClose();
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>
      )}

      {submenuItems && submenuItems.length > 0 && (
        <div className="context-menu-section">
          {submenuLabel && <div className="context-menu-label">{submenuLabel}</div>}
          {submenuItems.map((sub) => (
            <button
              key={sub.id}
              type="button"
              role="menuitem"
              className="context-menu-item"
              onClick={() => {
                sub.onSelect();
                onClose();
              }}
            >
              {sub.label}
            </button>
          ))}
        </div>
      )}
    </motion.div>
  );
}
