import {
  ChevronLeft,
  ChevronRight,
  Menu,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { motion } from "motion/react";
import { desktop, isTauriRuntime, type SyncStatusSnapshot } from "../desktop/bridge";
import { SyncStatusPill } from "./SyncStatusPill";
import { UpNextChip } from "./UpNextChip";
import { WindowControls } from "./WindowControls";
import type { AppMode, CalendarEventItem, CalendarViewMode } from "../types";

interface TopBarProps {
  mode: AppMode;
  title: string;
  view: CalendarViewMode;
  theme: "dark" | "light";
  events?: CalendarEventItem[];
  onSelectEvent?: (ev: CalendarEventItem) => void;
  syncStatus?: SyncStatusSnapshot | null;
  onOpenSyncSettings?: () => void;
  onToggleSidebar: () => void;
  onToggleMobileNav: () => void;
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
  events = [],
  onSelectEvent,
  syncStatus,
  onOpenSyncSettings,
  onToggleSidebar,
  onToggleMobileNav,
  onPrev,
  onNext,
  onToday,
  onViewChange,
  onOpenCommand,
  onNewEvent,
  onToggleTheme,
  onOpenSettings,
}: TopBarProps) {
  const inDesktop = isTauriRuntime();

  return (
    <header
      className={`topbar ${inDesktop ? "topbar-desktop" : ""}`}
      data-tauri-drag-region={inDesktop ? "" : undefined}
      onDoubleClick={(e) => {
        if (!inDesktop) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, input, select, a, .segmented")) return;
        void desktop.toggleMaximizeWindow();
      }}
    >
      <div className="topbar-left" data-tauri-drag-region={inDesktop ? "" : undefined}>
        {(mode === "calendar" || mode === "tasks") && (
          <button
            type="button"
            className="btn btn-ghost btn-icon mobile-only-btn"
            onClick={onToggleMobileNav}
            aria-label={mode === "calendar" ? "Open calendars" : "Open lists and projects"}
          >
            <Menu size={19} />
          </button>
        )}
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
              className="btn btn-ghost btn-icon hide-mobile"
              onClick={onPrev}
              aria-label="Previous period"
            >
              <ChevronLeft size={16} />
            </button>
            <button type="button" className="btn hide-mobile" onClick={onToday}>
              Today
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon hide-mobile"
              onClick={onNext}
              aria-label="Next period"
            >
              <ChevronRight size={16} />
            </button>
            <h1 className="current-range-title" style={{ margin: 0 }}>
              {title}
            </h1>
          </>
        ) : mode === "tasks" ? (
          <h1 className="current-range-title" style={{ margin: 0 }}>
            Tasks
          </h1>
        ) : mode === "search" ? (
          <h1 className="current-range-title" style={{ margin: 0 }}>
            Search
          </h1>
        ) : (
          <h1 className="current-range-title" style={{ margin: 0 }}>
            Settings
          </h1>
        )}
      </div>

      {inDesktop && (
        <div className="topbar-drag-spacer" data-tauri-drag-region />
      )}

      <div className="topbar-right">
        {mode === "calendar" && (
          <button
            type="button"
            className="btn mobile-only-btn mobile-today-btn"
            onClick={onToday}
          >
            Today
          </button>
        )}
        {onSelectEvent && events.length > 0 && (
          <UpNextChip events={events} onSelectEvent={onSelectEvent} />
        )}
        {syncStatus && onOpenSyncSettings && (
          <SyncStatusPill status={syncStatus} onClick={onOpenSyncSettings} />
        )}
        {mode === "calendar" && (
          <div className="segmented" role="tablist" aria-label="Calendar view">
            {(
              [
                ["timeGridDay", "Day"],
                ["timeGridWeek", "Week"],
                ["dayGridMonth", "Month"],
              ] as const
            ).map(([vKey, vLabel]) => (
              <button
                key={vKey}
                type="button"
                role="tab"
                aria-selected={view === vKey}
                className={view === vKey ? "active segmented-animated" : "segmented-animated"}
                onClick={() => onViewChange(vKey)}
              >
                {view === vKey && (
                  <motion.span
                    layoutId="cal-view-pill"
                    className="segmented-pill"
                    transition={{ type: "spring", stiffness: 480, damping: 36 }}
                  />
                )}
                <span className="segmented-text">{vLabel}</span>
              </button>
            ))}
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
          className="btn btn-ghost btn-icon hide-mobile"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
        >
          <Settings size={16} />
        </button>

        {inDesktop && <WindowControls />}
      </div>
    </header>
  );
}
