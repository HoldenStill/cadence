import { CalendarDays, CheckSquare, Plus, Search, Settings } from "lucide-react";
import type { AppMode } from "../types";

interface MobileBottomBarProps {
  mode: AppMode;
  openTaskCount: number;
  searchOpen: boolean;
  settingsOpen: boolean;
  hideFab?: boolean;
  onSelectMode: (mode: AppMode) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onAdd: () => void;
}

export function MobileBottomBar({
  mode,
  openTaskCount,
  searchOpen,
  settingsOpen,
  hideFab = false,
  onSelectMode,
  onOpenSearch,
  onOpenSettings,
  onAdd,
}: MobileBottomBarProps) {
  const isSearch = searchOpen || mode === "search";
  const isSettings = settingsOpen || mode === "settings";
  const overlayOpen = isSearch || isSettings;

  return (
    <>
      {!hideFab && !overlayOpen && (
        <button
          type="button"
          className="mobile-fab-floating"
          onClick={onAdd}
          aria-label={mode === "calendar" ? "Quick add event" : "Quick add task"}
        >
          <Plus size={24} strokeWidth={2.4} />
        </button>
      )}

      <nav className="mobile-bottom-bar" aria-label="Mobile navigation">
        <button
          type="button"
          className={`mobile-tab-btn ${mode === "calendar" && !overlayOpen ? "active" : ""}`}
          onClick={() => onSelectMode("calendar")}
          aria-label="Calendar"
          aria-current={mode === "calendar" && !overlayOpen ? "page" : undefined}
        >
          <span className="mobile-tab-icon-wrap">
            <CalendarDays size={21} strokeWidth={mode === "calendar" && !overlayOpen ? 2.25 : 1.8} />
          </span>
          <span>Calendar</span>
        </button>

        <button
          type="button"
          className={`mobile-tab-btn ${mode === "tasks" && !overlayOpen ? "active" : ""}`}
          onClick={() => onSelectMode("tasks")}
          aria-label="Tasks"
          aria-current={mode === "tasks" && !overlayOpen ? "page" : undefined}
        >
          <span className="mobile-tab-icon-wrap">
            <CheckSquare size={21} strokeWidth={mode === "tasks" && !overlayOpen ? 2.25 : 1.8} />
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
          className={`mobile-tab-btn ${isSearch ? "active" : ""}`}
          onClick={onOpenSearch}
          aria-label="Search"
          aria-current={isSearch ? "page" : undefined}
        >
          <span className="mobile-tab-icon-wrap">
            <Search size={21} strokeWidth={isSearch ? 2.25 : 1.8} />
          </span>
          <span>Search</span>
        </button>

        <button
          type="button"
          className={`mobile-tab-btn ${isSettings ? "active" : ""}`}
          onClick={onOpenSettings}
          aria-label="Settings"
          aria-current={isSettings ? "page" : undefined}
        >
          <span className="mobile-tab-icon-wrap">
            <Settings size={21} strokeWidth={isSettings ? 2.25 : 1.8} />
          </span>
          <span>Settings</span>
        </button>
      </nav>
    </>
  );
}
