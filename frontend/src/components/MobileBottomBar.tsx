import { CalendarDays, CheckSquare, Plus, SlidersHorizontal } from "lucide-react";
import type { AppMode } from "../types";

interface MobileBottomBarProps {
  mode: AppMode;
  openTaskCount: number;
  navOpen: boolean;
  onSelectMode: (mode: AppMode) => void;
  onAdd: () => void;
  onToggleNav: () => void;
}

export function MobileBottomBar({
  mode,
  openTaskCount,
  navOpen,
  onSelectMode,
  onAdd,
  onToggleNav,
}: MobileBottomBarProps) {
  return (
    <nav className="mobile-bottom-bar" aria-label="Mobile navigation">
      <button
        type="button"
        className={`mobile-tab-btn ${mode === "calendar" && !navOpen ? "active" : ""}`}
        onClick={() => onSelectMode("calendar")}
        aria-label="Calendar"
      >
        <CalendarDays size={20} strokeWidth={mode === "calendar" ? 2.2 : 1.8} />
        <span>Calendar</span>
      </button>

      <button
        type="button"
        className="mobile-fab-inline"
        onClick={onAdd}
        aria-label={mode === "calendar" ? "New event" : "Add task"}
      >
        <Plus size={22} strokeWidth={2.4} />
      </button>

      <button
        type="button"
        className={`mobile-tab-btn ${mode === "tasks" && !navOpen ? "active" : ""}`}
        onClick={() => onSelectMode("tasks")}
        aria-label="Tasks"
      >
        <span className="mobile-tab-icon-wrap">
          <CheckSquare size={20} strokeWidth={mode === "tasks" ? 2.2 : 1.8} />
          {openTaskCount > 0 && (
            <span className="mobile-tab-badge tabular">
              {openTaskCount > 99 ? "99+" : openTaskCount}
            </span>
          )}
        </span>
        <span>Tasks</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-btn ${navOpen ? "active" : ""}`}
        onClick={onToggleNav}
        aria-label={mode === "calendar" ? "Calendars and quick tasks" : "Lists and projects"}
      >
        <SlidersHorizontal size={20} strokeWidth={navOpen ? 2.2 : 1.8} />
        <span>{mode === "calendar" ? "Calendars" : "Lists"}</span>
      </button>
    </nav>
  );
}
