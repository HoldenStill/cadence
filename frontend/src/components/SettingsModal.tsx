import { FormEvent, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Bell,
  Calendar,
  CheckSquare,
  Database,
  Download,
  Keyboard,
  Lock,
  Monitor,
  Palette,
  RefreshCw,
  Rss,
  Share2,
  Trash2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { api } from "../api/client";
import { isTauriRuntime } from "../desktop/bridge";
import { DesktopSettingsPanel } from "./DesktopSettingsPanel";
import {
  getSupportedTimezones,
  THEME_PRESETS,
  type CalendarInfo,
  type MotionMode,
  type ProjectInfo,
  type UISettings,
} from "../types";
import { canUseWebNotifications } from "../utils/webNotifications";

export type SettingsTab = "appearance" | "calendar" | "tasks" | "data" | "desktop" | "shortcuts";

interface SettingsModalProps {
  settings: UISettings;
  calendars: CalendarInfo[];
  projects: ProjectInfo[];
  initialTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  notify?: (msg: string) => void;
  onProfileSwitched?: () => void;
  onUpdate: (updates: Partial<UISettings>) => void;
  onSyncNow: () => Promise<void>;
  onClearCache: () => void;
  onOpenShares: () => void;
  onOpenExternalCalendars?: () => void;
  onLogout: () => void;
  onClose: () => void;
}

const SHORTCUTS: [string, string][] = [
  ["1 / 2", "Switch between Calendar and Tasks"],
  ["D / 3 / W / M / A", "Day / 3-Day / Week / Month / Agenda view"],
  ["T", "Jump to Today"],
  ["[ / ]", "Previous / Next period"],
  ["N", "New event"],
  ["Cmd / Ctrl + K", "Open command palette (fuzzy search)"],
  ["Ctrl + Z / Y", "Undo / Redo"],
  ["?", "Open shortcuts & gestures guide"],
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
  onTabChange,
  notify = () => {},
  onProfileSwitched = () => {},
  onUpdate,
  onSyncNow,
  onClearCache,
  onOpenShares,
  onOpenExternalCalendars,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [syncing, setSyncing] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [passwordSource, setPasswordSource] = useState<"custom" | "env">("env");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const timezones = useMemo(() => getSupportedTimezones(), []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    void api.getVersion().then((r) => setAppVersion(r.version)).catch(() => {});
    void api
      .session()
      .then((s) => {
        if (s.password_source) setPasswordSource(s.password_source);
      })
      .catch(() => {});
  }, []);

  const TABS = isTauriRuntime()
    ? [
        ...BASE_TABS.slice(0, 4),
        { id: "desktop" as SettingsTab, label: "Desktop & Server", icon: <Monitor size={15} /> },
        BASE_TABS[4],
      ]
    : BASE_TABS;

  function selectTab(next: SettingsTab) {
    setTab(next);
    onTabChange?.(next);
  }

  async function handleSync() {
    setSyncing(true);
    try {
      await onSyncNow();
    } finally {
      setSyncing(false);
    }
  }

  async function handleToggleWebNotifications(checked: boolean) {
    if (!canUseWebNotifications()) {
      notify("Browser notifications are not supported in this browser");
      return;
    }
    if (checked && Notification.permission !== "granted") {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        notify("Notification permission was denied");
        return;
      }
    }
    onUpdate({ web_notifications_enabled: checked });
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (!curPw) {
      notify("Enter your current password");
      return;
    }
    if (newPw.length < 8) {
      notify("New password must be at least 8 characters");
      return;
    }
    if (newPw !== confirmPw) {
      notify("New passwords do not match");
      return;
    }
    setPwBusy(true);
    try {
      await api.changePassword(curPw, newPw);
      setPasswordSource("custom");
      setCurPw("");
      setNewPw("");
      setConfirmPw("");
      notify("Password updated (overrides env default)");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      setPwBusy(false);
    }
  }

  async function handleResetPassword() {
    if (!curPw) {
      notify("Enter your current custom password to reset");
      return;
    }
    setPwBusy(true);
    try {
      await api.resetPasswordOverride(curPw);
      setPasswordSource("env");
      setCurPw("");
      notify("Reverted to CADENCE_UI_PASSWORD env variable");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to reset password");
    } finally {
      setPwBusy(false);
    }
  }

  return (
    <section className="settings-workspace" aria-label="Settings">
      <div className="settings-layout settings-workspace-layout">
        <nav className="settings-sidebar settings-workspace-sidebar" role="tablist" aria-label="Settings sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`settings-nav-item ${tab === t.id ? "active" : ""}`}
              onClick={() => selectTab(t.id)}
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

        <div className="settings-workspace-main">
          <div className="settings-content settings-workspace-content">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
                className="settings-pane-inner"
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

              <label className="field">
                <span className="field-label">Density</span>
                <div className="segmented" style={{ maxWidth: 260 }}>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={(settings.ui_density || "comfortable") === "comfortable" ? "active" : ""}
                    onClick={() => onUpdate({ ui_density: "comfortable" })}
                  >
                    Comfortable
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={settings.ui_density === "compact" ? "active" : ""}
                    onClick={() => onUpdate({ ui_density: "compact" })}
                  >
                    Compact
                  </button>
                </div>
              </label>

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
                        style={selected && settings.custom_accent ? { borderColor: swatch[2] } : undefined}
                        onClick={() => onUpdate({ theme_preset: preset.id, custom_accent: "" })}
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
                  {!timezones.includes(settings.timezone) && (
                    <option value={settings.timezone}>{settings.timezone}</option>
                  )}
                  {timezones.map((tz) => (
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
                  <span className="field-label">Grid initial scroll hour</span>
                  <select
                    className="select-compact"
                    value={String(settings.grid_start_hour ?? 6)}
                    onChange={(e) => onUpdate({ grid_start_hour: Number(e.target.value) })}
                  >
                    {Array.from({ length: 13 }, (_, h) => (
                      <option key={h} value={String(h)}>
                        {String(h).padStart(2, "0")}:00
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="field">
                <span className="field-label">Default calendar</span>
                <select
                  className="select-compact"
                  value={settings.default_calendar_id || ""}
                  onChange={(e) => onUpdate({ default_calendar_id: e.target.value })}
                >
                  <option value="">First available</option>
                  {calendars
                    .filter((c) => !c.read_only)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </label>

              <div className="field" style={{ paddingTop: 6, borderTop: "1px solid var(--border-subtle)" }}>
                <span className="field-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Bell size={12} /> Browser reminders
                </span>
                <label className="settings-toggle-row">
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>Web tab notifications</div>
                    <div className="settings-hint">
                      Fires while a Cadence tab is open. Background notifications require the native Desktop or iOS app.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.web_notifications_enabled)}
                    onChange={(e) => void handleToggleWebNotifications(e.target.checked)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Default event reminder lead</span>
                  <select
                    className="select-compact"
                    value={String(settings.default_event_lead_minutes ?? 15)}
                    onChange={(e) =>
                      onUpdate({ default_event_lead_minutes: Number(e.target.value) })
                    }
                  >
                    <option value="0">At start</option>
                    <option value="5">5 min before</option>
                    <option value="10">10 min before</option>
                    <option value="15">15 min before</option>
                    <option value="30">30 min before</option>
                    <option value="60">1 hour before</option>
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
                <span className="field-label">Synchronization &amp; backup</span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn" onClick={() => void handleSync()} disabled={syncing}>
                    <RefreshCw size={14} className={syncing ? "spin-icon" : ""} />
                    {syncing ? "Syncing..." : "Sync now"}
                  </button>
                  <a
                    className="btn"
                    href={api.exportBackupUrl}
                    download
                    style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <Download size={14} />
                    Export backup (.zip)
                  </a>
                </div>
              </div>

              <div className="field">
                <span className="field-label">Calendar sharing</span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn" onClick={onOpenShares}>
                    <Share2 size={14} />
                    Shared feeds
                  </button>
                  {onOpenExternalCalendars && (
                    <button type="button" className="btn" onClick={onOpenExternalCalendars}>
                      <Rss size={14} />
                      Subscriptions &amp; .ics import
                    </button>
                  )}
                </div>
              </div>

              <form
                onSubmit={(e) => void handleChangePassword(e)}
                className="field"
                style={{ paddingTop: 10, borderTop: "1px solid var(--border-subtle)", gap: 8 }}
              >
                <span className="field-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Lock size={12} /> Password &amp; security (source:{" "}
                  {passwordSource === "custom" ? "Custom override" : "Env default"})
                </span>
                <input
                  type="password"
                  className="input input-full"
                  placeholder="Current password"
                  autoComplete="current-password"
                  value={curPw}
                  onChange={(e) => setCurPw(e.target.value)}
                />
                <div className="field-row">
                  <input
                    type="password"
                    className="input input-full"
                    placeholder="New password (min 8 chars)"
                    autoComplete="new-password"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                  />
                  <input
                    type="password"
                    className="input input-full"
                    placeholder="Confirm new password"
                    autoComplete="new-password"
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="submit" className="btn btn-primary" disabled={pwBusy}>
                    Change password
                  </button>
                  {passwordSource === "custom" && (
                    <button
                      type="button"
                      className="btn"
                      disabled={pwBusy}
                      onClick={() => void handleResetPassword()}
                    >
                      Reset to env default
                    </button>
                  )}
                </div>
              </form>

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

          <div className="settings-workspace-footer">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <button type="button" className="btn btn-danger" onClick={onLogout}>
                Sign out
              </button>
              {appVersion && (
                <span className="settings-hint tabular">Cadence v{appVersion}</span>
              )}
            </div>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
