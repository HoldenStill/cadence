import { CalendarDays, CheckSquare, RefreshCw, Settings } from "lucide-react";
import { motion } from "motion/react";
import type { AppMode } from "../types";

interface AppRailProps {
  mode: AppMode;
  openTaskCount: number;
  syncing?: boolean;
  syncOffline?: boolean;
  syncPending?: number;
  syncTitle?: string;
  onSyncNow?: () => void;
  onChangeMode: (mode: AppMode) => void;
}

export function AppRail({
  mode,
  openTaskCount,
  syncing = false,
  syncOffline = false,
  syncPending = 0,
  syncTitle = "Sync now",
  onSyncNow,
  onChangeMode,
}: AppRailProps) {
  return (
    <nav className="app-rail" aria-label="Workspace switcher">
      <button
        type="button"
        className={`rail-btn ${mode === "calendar" ? "active" : ""}`}
        onClick={() => onChangeMode("calendar")}
        aria-label="Calendar workspace"
        title="Calendar (1)"
      >
        {mode === "calendar" && (
          <motion.span
            layoutId="rail-active-bg"
            className="rail-active-pill"
            transition={{ type: "spring", stiffness: 460, damping: 34 }}
          />
        )}
        <span className="rail-content">
          <CalendarDays size={19} />
          <span className="rail-label">Cal</span>
        </span>
      </button>
      <button
        type="button"
        className={`rail-btn ${mode === "tasks" ? "active" : ""}`}
        onClick={() => onChangeMode("tasks")}
        aria-label="Tasks workspace"
        title="Tasks (2)"
      >
        {mode === "tasks" && (
          <motion.span
            layoutId="rail-active-bg"
            className="rail-active-pill"
            transition={{ type: "spring", stiffness: 460, damping: 34 }}
          />
        )}
        <span className="rail-content">
          <span style={{ position: "relative", display: "inline-flex" }}>
            <CheckSquare size={19} />
            {openTaskCount > 0 && (
              <span className="rail-badge tabular">{openTaskCount > 99 ? "99+" : openTaskCount}</span>
            )}
          </span>
          <span className="rail-label">Tasks</span>
        </span>
      </button>

      <button
        type="button"
        className={`rail-btn ${mode === "settings" ? "active" : ""}`}
        onClick={() => onChangeMode("settings")}
        aria-label="Settings workspace"
        title="Settings"
      >
        {mode === "settings" && (
          <motion.span
            layoutId="rail-active-bg"
            className="rail-active-pill"
            transition={{ type: "spring", stiffness: 460, damping: 34 }}
          />
        )}
        <span className="rail-content">
          <Settings size={18} />
          <span className="rail-label">Prefs</span>
        </span>
      </button>

      {onSyncNow && (
        <button
          type="button"
          className="rail-btn rail-sync-btn"
          onClick={onSyncNow}
          disabled={syncing}
          aria-label="Sync now"
          title={syncTitle}
        >
          <span className="rail-content" style={{ position: "relative" }}>
            <RefreshCw size={17} className={syncing ? "spin-icon" : ""} />
            {(syncOffline || syncPending > 0) && (
              <span
                className="rail-sync-dot"
                style={{ background: syncOffline ? "#D99A3B" : "var(--accent-primary)" }}
              />
            )}
          </span>
          <span className="rail-label">Sync</span>
        </button>
      )}
    </nav>
  );
}
