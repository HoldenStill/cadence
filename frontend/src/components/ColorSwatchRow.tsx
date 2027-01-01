import { EVENT_PALETTE } from "../types";

interface ColorSwatchRowProps {
  selectedHex: string | null | undefined;
  onSelect: (hex: string) => void;
  onClear?: () => void;
  size?: number;
  className?: string;
}

export function ColorSwatchRow({
  selectedHex,
  onSelect,
  onClear,
  size = 22,
  className = "swatch-grid",
}: ColorSwatchRowProps) {
  return (
    <div className={className} style={{ alignItems: "center" }}>
      {EVENT_PALETTE.map((c) => {
        const selected = selectedHex?.toUpperCase() === c.hex.toUpperCase();
        return (
          <button
            key={c.hex}
            type="button"
            aria-label={c.name}
            title={c.name}
            className={`swatch-btn ${selected ? "selected" : ""}`}
            style={{ width: size, height: size, background: c.hex, flexShrink: 0 }}
            onClick={() => onSelect(c.hex)}
          />
        );
      })}
      {onClear && (
        <button
          type="button"
          className="btn btn-ghost"
          style={{ height: Math.max(20, size), padding: "0 6px", fontSize: 11 }}
          onClick={onClear}
        >
          Clear
        </button>
      )}
    </div>
  );
}
