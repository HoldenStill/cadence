import { useState, type ReactNode } from "react";
import {
  Calendar,
  CheckSquare,
  Database,
  Keyboard,
  Monitor,
  Palette,
  RefreshCw,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { isTauriRuntime } from "../desktop/bridge";
import { DesktopSettingsPanel } from "./DesktopSettingsPanel";
import {
  THEME_PRESETS,
  type CalendarInfo,
  type MotionMode,
  type ProjectInfo,
  type UISettings,
} from "../types";

export type SettingsTab = "appearance" | "calendar" | "tasks" | "data" | "desktop" | "shortcuts";

interface SettingsModalProps {
  settings: UISettings;
  calendars: CalendarInfo[];
  projects: ProjectInfo[];
  initialTab?: SettingsTab;
  notify?: (msg: string) => void;
  onProfileSwitched?: () => void;
  onUpdate: (updates: Partial<UISettings>) => void;
  onSyncNow: () => Promise<void>;
  onClearCache: () => void;
  onOpenShares: () => void;
  onLogout: () => void;
  onClose: () => void;
}

const COMMON_TIMEZONES = [
  "America/Chicago",
  "America/New_York",
  "America/Denver",
  "America/Los_Angeles",
  "America/Phoenix",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
];

const SHORTCUTS: [string, string][] = [
  ["1 / 2", "Switch between Calendar and Tasks"],
  ["D / W / M", "Day / Week / Month calendar view"],
  ["T", "Jump to Today"],
  ["[ / ]", "Previous / Next period"],
  ["N", "New event"],
  ["Cmd / Ctrl + K", "Open command palette"],
  ["Esc", "Close inspector, menu, or modal"],
];

const BASE_TABS: { id: SettingsTab; label: string; icon: ReactNode }[] = [
  { id: "appearance", label: "Appearance", icon: <Palette size={15} /> },
  { id: "calendar", label: "Calendar", icon: <Calendar size={15} /> },
  { id: "tasks", label: "Tasks", icon: <CheckSquare size={15} /> },
  { id: "data", label: "Data & Sync", icon: <Database size={15} /> },
  { id: "shortcuts", label: "Shortcuts", icon: <Keyboard size={15} /> },
];

export function SettingsModal({
  settings,
  calendars,
  projects,
  initialTab = "appearance",
  notify = () => {},
  onProfileSwitched = () => {},
  onUpdate,
  onSyncNow,
  onClearCache,
  onOpenShares,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [syncing, setSyncing] = useState(false);
  const TABS = isTauriRuntime()
    ? [
        ...BASE_TABS.slice(0, 4),
        { id: "desktop" as SettingsTab, label: "Desktop & Server", icon: <Monitor size={15} /> },
        BASE_TABS[4],
      ]
    : BASE_TABS;

  async function handleSync() {
    setSyncing(true);
    try {
      await onSyncNow();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <motion.div
      className="modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
      onClick={onClose}
    >
      <motion.div
        className="modal settings-modal"
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Settings"
      >
        <div className="modal-header">
          <span>Settings</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-sidebar" role="tablist" aria-label="Settings sections">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`settings-nav-item ${tab === t.id ? "active" : ""}`}
                onClick={() => setTab(t.id)}
              >
                {tab === t.id && (
                  <motion.span
                    layoutId="settings-nav-pill"
                    className="settings-nav-pill"
                    transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  />
                )}
                <span className="settings-nav-content">
                  {t.icon}
                  <span>{t.label}</span>
                </span>
              </button>
            ))}
          </nav>

          <div className="modal-body settings-content">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={tab}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
            >
          {tab === "appearance" && (
            <>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Mode</span>
                  <div className="segmented" style={{ width: "100%" }}>
                    <button
                      type="button"
                      style={{ flex: 1 }}
                      className={settings.theme === "dark" ? "active" : ""}
                      onClick={() => onUpdate({ theme: "dark" })}
                    >
                      Dark
                    </button>
                    <button
                      type="button"
                      style={{ flex: 1 }}
                      className={settings.theme === "light" ? "active" : ""}
                      onClick={() => onUpdate({ theme: "light" })}
                    >
                      Light
                    </button>
                  </div>
                </label>

                <label className="field">
                  <span className="field-label">Motion & animations</span>
                  <select
                    className="select-compact"
                    value={settings.motion_mode}
                    onChange={(e) => onUpdate({ motion_mode: e.target.value as MotionMode })}
                  >
                    <option value="system">System default</option>
                    <option value="full">Full animations</option>
                    <option value="reduced">Reduced</option>
                  </select>
                </label>
              </div>

              <div className="field">
                <span className="field-label">Color preset</span>
                <div className="preset-grid">
                  {THEME_PRESETS.map((preset) => {
                    const swatch = settings.theme === "dark" ? preset.darkSwatch : preset.lightSwatch;
                    const selected = settings.theme_preset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`preset-card ${selected ? "selected" : ""}`}
                        onClick={() => onUpdate({ theme_preset: preset.id })}
                      >
                        <div className="preset-swatches">
                          <span style={{ background: swatch[0] }} />
                          <span style={{ background: swatch[1] }} />
                          <span style={{ background: swatch[2] }} />
                        </div>
                        <span>{preset.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="field">
                <span className="field-label">Custom accent color</span>
                <div className="accent-row">
                  <input
                    type="color"
                    className="color-input-native"
                    aria-label="Custom accent color"
                    value={settings.custom_accent || "#5b8def"}
                    onChange={(e) => onUpdate({ custom_accent: e.target.value })}
                  />
                  <span className="settings-hint tabular" style={{ flex: 1 }}>
                    {settings.custom_accent
                      ? `Custom override: ${settings.custom_accent.toUpperCase()}`
                      : "Using preset accent color"}
                  </span>
                  {settings.custom_accent && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onUpdate({ custom_accent: "" })}
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </>
          )}

          {tab === "calendar" && (
            <>
              <label className="field">
                <span className="field-label">Timezone</span>
                <select
                  className="select-compact"
                  value={settings.timezone}
                  onChange={(e) => onUpdate({ timezone: e.target.value })}
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-toggle-row">
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>Force Cadence timezone</div>
                  <div className="settings-hint">
                    Always display times in {settings.timezone}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.force_timezone}
                  onChange={(e) => onUpdate({ force_timezone: e.target.checked })}
                />
              </label>

              <div className="field-row">
                <label className="field">
                  <span className="field-label">Clock format</span>
                  <select
                    className="select-compact"
                    value={settings.clock_format}
                    onChange={(e) => onUpdate({ clock_format: e.target.value as "12h" | "24h" })}
                  >
                    <option value="12h">12-hour</option>
                    <option value="24h">24-hour</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Week starts on</span>
                  <select
                    className="select-compact"
                    value={String(settings.week_start)}
                    onChange={(e) => onUpdate({ week_start: Number(e.target.value) as 0 | 1 })}
                  >
                    <option value="0">Sunday</option>
                    <option value="1">Monday</option>
                  </select>
                </label>
              </div>

              <div className="field-row">
                <label className="field">
                  <span className="field-label">Working hours start</span>
                  <input
                    type="time"
                    className="input tabular"
                    value={settings.working_hours_start}
                    onChange={(e) => onUpdate({ working_hours_start: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Working hours end</span>
                  <input
                    type="time"
                    className="input tabular"
                    value={settings.working_hours_end}
                    onChange={(e) => onUpdate({ working_hours_end: e.target.value })}
                  />
                </label>
              </div>

              <div className="field-row">
                <label className="field">
                  <span className="field-label">Default event duration</span>
                  <select
                    className="select-compact"
                    value={String(settings.default_event_duration)}
                    onChange={(e) =>
                      onUpdate({ default_event_duration: Number(e.target.value) })
                    }
                  >
                    <option value="15">15 min</option>
                    <option value="30">30 min</option>
                    <option value="45">45 min</option>
                    <option value="60">60 min</option>
                    <option value="90">90 min</option>
                    <option value="120">2 hours</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Default calendar</span>
                  <select
                    className="select-compact"
                    value={settings.default_calendar_id || ""}
                    onChange={(e) => onUpdate({ default_calendar_id: e.target.value })}
                  >
                    <option value="">First available</option>
                    {calendars.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}

          {tab === "tasks" && (
            <>
              <label className="field">
                <span className="field-label">Subtask display</span>
                <select
                  className="select-compact"
                  value={settings.task_view_mode}
                  onChange={(e) => onUpdate({ task_view_mode: e.target.value as "tree" | "flat" })}
                >
                  <option value="tree">Tree</option>
                  <option value="flat">Flat</option>
                </select>
              </label>

              <label className="field">
                <span className="field-label">Default project for quick-add</span>
                <select
                  className="select-compact"
                  value={settings.default_project_id ? String(settings.default_project_id) : ""}
                  onChange={(e) =>
                    onUpdate({
                      default_project_id: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                >
                  <option value="">Inbox / first project</option>
                  {projects.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {tab === "data" && (
            <>
              <label className="field">
                <span className="field-label">Sync interval</span>
                <select
                  className="select-compact"
                  value={String(settings.sync_interval_seconds ?? 45)}
                  onChange={(e) =>
                    onUpdate({ sync_interval_seconds: Number(e.target.value) })
                  }
                >
                  <option value="15">Every 15 seconds</option>
                  <option value="30">Every 30 seconds</option>
                  <option value="45">Every 45 seconds</option>
                  <option value="60">Every minute</option>
                  <option value="300">Every 5 minutes</option>
                  <option value="900">Every 15 minutes</option>
                  <option value="0">Manual only</option>
                </select>
              </label>

              <div className="field">
                <span className="field-label">Synchronization</span>
                <button type="button" className="btn" onClick={() => void handleSync()} disabled={syncing}>
                  <RefreshCw size={14} className={syncing ? "spin-icon" : ""} />
                  {syncing ? "Syncing..." : "Sync now"}
                </button>
              </div>

              <div className="field">
                <span className="field-label">Calendar sharing</span>
                <button type="button" className="btn" onClick={onOpenShares}>
                  <Share2 size={14} />
                  Shared feeds
                </button>
              </div>

              <div className="field">
                <span className="field-label">Local cache</span>
                <button type="button" className="btn" onClick={onClearCache}>
                  <Trash2 size={14} />
                  Clear local cache
                </button>
              </div>
            </>
          )}

          {tab === "desktop" && isTauriRuntime() && (
            <DesktopSettingsPanel notify={notify} onProfileSwitched={onProfileSwitched} />
          )}

          {tab === "shortcuts" && (
            <div className="shortcut-list">
              {SHORTCUTS.map(([keys, desc]) => (
                <div key={keys} className="shortcut-row">
                  <span>{desc}</span>
                  <kbd className="kbd tabular">{keys}</kbd>
                </div>
              ))}
            </div>
          )}
            </motion.div>
          </AnimatePresence>
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: "space-between" }}>
          <button type="button" className="btn btn-danger" onClick={onLogout}>
            Sign out
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
