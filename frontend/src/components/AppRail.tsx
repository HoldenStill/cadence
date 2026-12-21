import { CalendarDays, CheckSquare } from "lucide-react";
import type { AppMode } from "../types";

interface AppRailProps {
  mode: AppMode;
  openTaskCount: number;
  onChangeMode: (mode: AppMode) => void;
}

export function AppRail({ mode, openTaskCount, onChangeMode }: AppRailProps) {
  return (
    <nav className="app-rail" aria-label="Workspace switcher">
      <button
        type="button"
        className={`rail-btn ${mode === "calendar" ? "active" : ""}`}
        onClick={() => onChangeMode("calendar")}
        aria-label="Calendar workspace"
        title="Calendar (1)"
      >
        <CalendarDays size={19} />
        <span className="rail-label">Cal</span>
      </button>
      <button
        type="button"
        className={`rail-btn ${mode === "tasks" ? "active" : ""}`}
        onClick={() => onChangeMode("tasks")}
        aria-label="Tasks workspace"
        title="Tasks (2)"
      >
        <span style={{ position: "relative", display: "inline-flex" }}>
          <CheckSquare size={19} />
          {openTaskCount > 0 && (
            <span className="rail-badge tabular">{openTaskCount > 99 ? "99+" : openTaskCount}</span>
          )}
        </span>
        <span className="rail-label">Tasks</span>
      </button>
    </nav>
  );
}
