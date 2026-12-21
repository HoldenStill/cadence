import {
  ChevronLeft,
  ChevronRight,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import type { AppMode, CalendarViewMode } from "../types";

interface TopBarProps {
  mode: AppMode;
  title: string;
  view: CalendarViewMode;
  theme: "dark" | "light";
  onToggleSidebar: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onViewChange: (v: CalendarViewMode) => void;
  onOpenCommand: () => void;
  onNewEvent: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export function TopBar({
  mode,
  title,
  view,
  theme,
  onToggleSidebar,
  onPrev,
  onNext,
  onToday,
  onViewChange,
  onOpenCommand,
  onNewEvent,
  onToggleTheme,
  onOpenSettings,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        {mode === "calendar" && (
          <button
            type="button"
            className="btn btn-ghost btn-icon hide-mobile"
            onClick={onToggleSidebar}
            aria-label="Toggle sidebar"
            title="Toggle sidebar"
          >
            <PanelLeft size={16} />
          </button>
        )}
        <div className="brand-mark">
          <span className="brand-dot" />
          <span className="brand-label">Cadence</span>
        </div>
        {mode === "calendar" ? (
          <>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onPrev}
              aria-label="Previous period"
            >
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="btn" onClick={onToday}>
              Today
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onNext}
              aria-label="Next period"
            >
              <ChevronRight size={16} />
            </button>
            <h1 className="current-range-title" style={{ margin: 0 }}>
              {title}
            </h1>
          </>
        ) : (
          <h1 className="current-range-title" style={{ margin: 0 }}>
            Tasks
          </h1>
        )}
      </div>

      <div className="topbar-right">
        {mode === "calendar" && (
          <div className="segmented" role="tablist" aria-label="Calendar view">
            <button
              type="button"
              role="tab"
              aria-selected={view === "timeGridDay"}
              className={view === "timeGridDay" ? "active" : ""}
              onClick={() => onViewChange("timeGridDay")}
            >
              Day
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "timeGridWeek"}
              className={view === "timeGridWeek" ? "active" : ""}
              onClick={() => onViewChange("timeGridWeek")}
            >
              Week
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "dayGridMonth"}
              className={view === "dayGridMonth" ? "active" : ""}
              onClick={() => onViewChange("dayGridMonth")}
            >
              Month
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn hide-mobile"
          onClick={onOpenCommand}
          title="Command palette (Ctrl/Cmd+K)"
        >
          <Search size={14} />
          <span className="kbd">⌘K</span>
        </button>

        <button
          type="button"
          className="btn btn-primary"
          onClick={onNewEvent}
          aria-label="New event"
        >
          <Plus size={14} />
          <span className="hide-mobile">New event</span>
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onToggleTheme}
          aria-label="Toggle theme"
          title="Toggle dark/light theme"
        >
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
        >
          <Settings size={16} />
        </button>
      </div>
    </header>
  );
}
