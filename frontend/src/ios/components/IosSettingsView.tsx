import { useCallback, useEffect, useState } from "react";
import { Bell, LogOut, Plus, RefreshCw, RotateCcw, Rss, Trash2 } from "lucide-react";
import {
  desktop,
  type OutboxItem,
  type ProfilesStore,
  type SyncStatusSnapshot,
} from "../../desktop/bridge";
import {
  THEME_PRESETS,
  type ThemePreset,
  type UISettings,
} from "../../types";
import { iosBridge, isNativeIosRuntime, setHapticsEnabledCache, type IosSettings } from "../bridge";

interface IosSettingsViewProps {
  uiSettings: UISettings;
  onUpdateUiSettings: (updates: Partial<UISettings>) => void;
  onOpenExternalCalendars?: () => void;
  onSyncNow: () => Promise<void>;
  onProfileSwitched: () => void;
  onClearCache: () => void;
  onLogout: () => void;
  notify: (msg: string) => void;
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

export function IosSettingsView({
  uiSettings,
  onUpdateUiSettings,
  onOpenExternalCalendars,
  onSyncNow,
  onProfileSwitched,
  onClearCache,
  onLogout,
  notify,
}: IosSettingsViewProps) {
  const nativeIos = isNativeIosRuntime();
  const [iosSettings, setIosSettings] = useState<IosSettings | null>(null);
  const [profiles, setProfiles] = useState<ProfilesStore>({ active_profile_id: null, profiles: [] });
  const [syncStatus, setSyncStatus] = useState<SyncStatusSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [addingServer, setAddingServer] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newSelfSigned, setNewSelfSigned] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const reloadNative = useCallback(async () => {
    if (!nativeIos) return;
    try {
      const [s, p, st, ob] = await Promise.all([
        iosBridge.getSettings(),
        iosBridge.listProfiles(),
        desktop.getSyncStatus(),
        desktop.listOutbox(),
      ]);
      setIosSettings(s);
      setHapticsEnabledCache(s.haptics_enabled);
      setProfiles(p);
      setSyncStatus(st);
      setOutbox(ob);
    } catch {
      // ignore in preview
    }
  }, [nativeIos]);

  useEffect(() => {
    void reloadNative();
  }, [reloadNative]);

  async function patchIos<K extends keyof IosSettings>(key: K, value: IosSettings[K]) {
    if (!iosSettings) return;
    const next = { ...iosSettings, [key]: value };
    setIosSettings(next);
    if (key === "haptics_enabled") {
      setHapticsEnabledCache(Boolean(value));
    }
    iosBridge.haptic("selection");
    try {
      const saved = await iosBridge.saveSettings(next);
      setIosSettings(saved);
    } catch (err) {
      setIosSettings(iosSettings);
      notify(err instanceof Error ? err.message : "Failed to save setting");
    }
  }

  async function handleEnableNotifications() {
    const granted = await iosBridge.requestNotificationPermission();
    if (granted) {
      await patchIos("notifications_enabled", true);
      await iosBridge.rescheduleNotifications();
      iosBridge.haptic("success");
      notify("Local notifications enabled");
    } else {
      iosBridge.haptic("warning");
      notify("Enable notifications in iOS Settings → Cadence");
    }
  }

  async function handleAddServer() {
    if (!newUrl.trim()) return;
    try {
      const updated = await iosBridge.upsertProfile({
        name: newName.trim() || newUrl.trim(),
        url: newUrl.trim(),
        allow_self_signed_tls: newSelfSigned,
        activate: false,
      });
      setProfiles(updated);
      setNewName("");
      setNewUrl("");
      setNewSelfSigned(false);
      setAddingServer(false);
      iosBridge.haptic("success");
      notify("Server saved");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to add server");
    }
  }

  async function handleSwitchServer(id: string) {
    try {
      const updated = await iosBridge.switchProfile(id);
      setProfiles(updated);
      iosBridge.haptic("selection");
      notify("Switched server");
      onProfileSwitched();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to switch server");
    }
  }

  async function handleManualSync() {
    setSyncing(true);
    try {
      if (nativeIos) await desktop.triggerSync();
      await onSyncNow();
      await reloadNative();
      iosBridge.haptic("success");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="ios-settings-scroll">
      {/* Appearance */}
      <section className="ios-group">
        <h2 className="ios-group-title">Appearance</h2>
        <div className="ios-group-card">
          <div className="ios-row">
            <span>Dark mode</span>
            <input
              type="checkbox"
              className="ios-switch"
              checked={uiSettings.theme === "dark"}
              onChange={(e) => {
                iosBridge.haptic("selection");
                onUpdateUiSettings({ theme: e.target.checked ? "dark" : "light" });
              }}
            />
          </div>
          <div className="ios-preset-grid">
            {THEME_PRESETS.map((preset) => {
              const active = (uiSettings.theme_preset || "slate") === preset.id;
              const swatch = uiSettings.theme === "dark" ? preset.darkSwatch : preset.lightSwatch;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`ios-preset-chip ${active ? "active" : ""}`}
                  onClick={() => {
                    iosBridge.haptic("selection");
                    onUpdateUiSettings({ theme_preset: preset.id as ThemePreset });
                  }}
                >
                  <span className="ios-preset-dot" style={{ background: swatch[2] }} />
                  <span>{preset.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Calendar & Tasks Preferences */}
      <section className="ios-group">
        <h2 className="ios-group-title">Calendar &amp; Tasks</h2>
        <div className="ios-group-card">
          <div className="ios-row">
            <span>Time zone</span>
            <select
              className="input"
              style={{ maxWidth: 180, fontSize: 13 }}
              value={uiSettings.timezone}
              onChange={(e) => onUpdateUiSettings({ timezone: e.target.value })}
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <div className="ios-row">
            <span>24-hour clock</span>
            <input
              type="checkbox"
              className="ios-switch"
              checked={uiSettings.clock_format === "24h"}
              onChange={(e) =>
                onUpdateUiSettings({ clock_format: e.target.checked ? "24h" : "12h" })
              }
            />
          </div>
          <div className="ios-row">
            <span>Start week on Monday</span>
            <input
              type="checkbox"
              className="ios-switch"
              checked={uiSettings.week_start === 1}
              onChange={(e) => onUpdateUiSettings({ week_start: e.target.checked ? 1 : 0 })}
            />
          </div>
          {onOpenExternalCalendars && (
            <button type="button" className="ios-row" onClick={onOpenExternalCalendars}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Rss size={16} color="var(--accent-primary)" />
                Subscriptions &amp; .ics import
              </span>
              <span style={{ color: "var(--text-muted)", fontSize: 13 }}>Manage</span>
            </button>
          )}
        </div>
      </section>

      {/* Native iOS Notifications & Haptics */}
      {nativeIos && iosSettings && (
        <section className="ios-group">
          <h2 className="ios-group-title">Notifications &amp; Haptics</h2>
          <div className="ios-group-card">
            <button
              type="button"
              className="ios-row"
              onClick={() => void handleEnableNotifications()}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <Bell size={16} color="var(--accent-primary)" />
                Allow local reminders
              </span>
              <span style={{ color: "var(--accent-primary)", fontSize: 14, fontWeight: 600 }}>
                {iosSettings.notifications_enabled ? "Refresh" : "Enable"}
              </span>
            </button>
            <div className="ios-row">
              <span>Reminders enabled</span>
              <input
                type="checkbox"
                className="ios-switch"
                checked={iosSettings.notifications_enabled}
                onChange={(e) => void patchIos("notifications_enabled", e.target.checked)}
              />
            </div>
            {iosSettings.notifications_enabled && (
              <>
                <div className="ios-row">
                  <span>Event lead time</span>
                  <select
                    className="input"
                    style={{ width: 110, fontSize: 13 }}
                    value={iosSettings.event_lead_minutes}
                    onChange={(e) =>
                      void patchIos("event_lead_minutes", Number(e.target.value) || 0)
                    }
                  >
                    <option value={0}>At start</option>
                    <option value={5}>5 min</option>
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={60}>1 hour</option>
                  </select>
                </div>
                <div className="ios-row">
                  <span>Task due alerts</span>
                  <input
                    type="checkbox"
                    className="ios-switch"
                    checked={iosSettings.task_due_reminders}
                    onChange={(e) => void patchIos("task_due_reminders", e.target.checked)}
                  />
                </div>
                <div className="ios-row">
                  <span>Notification sound</span>
                  <input
                    type="checkbox"
                    className="ios-switch"
                    checked={iosSettings.notification_sound}
                    onChange={(e) => void patchIos("notification_sound", e.target.checked)}
                  />
                </div>
              </>
            )}
            <div className="ios-row">
              <span>App icon task badge</span>
              <input
                type="checkbox"
                className="ios-switch"
                checked={iosSettings.app_icon_badge}
                onChange={(e) => void patchIos("app_icon_badge", e.target.checked)}
              />
            </div>
            <div className="ios-row">
              <span>Haptic feedback</span>
              <input
                type="checkbox"
                className="ios-switch"
                checked={iosSettings.haptics_enabled}
                onChange={(e) => void patchIos("haptics_enabled", e.target.checked)}
              />
            </div>
          </div>
          <p className="ios-group-footnote">
            Sideloaded free Apple ID apps cannot use remote APNs push, so Cadence pre-schedules up
            to 60 upcoming reminders locally on-device whenever you sync.
          </p>
        </section>
      )}

      {/* Servers & Sync */}
      <section className="ios-group">
        <h2 className="ios-group-title">Sync &amp; Servers</h2>
        <div className="ios-group-card">
          <button type="button" className="ios-row" onClick={() => void handleManualSync()}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <RefreshCw size={16} className={syncing ? "spin" : ""} color="var(--accent-primary)" />
              Sync now
            </span>
            <span style={{ color: "var(--text-muted)", fontSize: 13 }}>
              {syncStatus
                ? `${syncStatus.online ? "Online" : "Offline"} · ${syncStatus.pending} queued`
                : "Tap to refresh"}
            </span>
          </button>

          {nativeIos &&
            profiles.profiles.map((p) => {
              const active = p.id === profiles.active_profile_id;
              return (
                <div key={p.id} className="ios-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>
                      {p.name}
                      {active ? " · Active" : ""}
                    </div>
                    <div
                      className="ios-row-sub"
                      style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    >
                      {p.url}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {!active && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleSwitchServer(p.id)}
                      >
                        Use
                      </button>
                    )}
                    {profiles.profiles.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label="Delete server"
                        onClick={() =>
                          void iosBridge.deleteProfile(p.id).then(setProfiles)
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

          {nativeIos && (
            <button
              type="button"
              className="ios-row"
              onClick={() => setAddingServer((v) => !v)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "var(--accent-primary)" }}>
                <Plus size={16} />
                Add server URL
              </span>
            </button>
          )}

          {nativeIos && addingServer && (
            <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                className="input input-full"
                placeholder="Name (e.g. Work)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                className="input input-full"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="https://cadence.example.com"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
              />
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
                <span>Allow self-signed TLS</span>
                <input
                  type="checkbox"
                  className="ios-switch"
                  checked={newSelfSigned}
                  onChange={(e) => setNewSelfSigned(e.target.checked)}
                />
              </label>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn" onClick={() => setAddingServer(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleAddServer()}
                >
                  Save
                </button>
              </div>
            </div>
          )}

          {outbox.map((item) => (
            <div key={item.seq} className="ios-row" style={{ fontSize: 13 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong>{item.op_type}</strong> · {item.status}
                {item.last_error && <div className="ios-row-sub">{item.last_error}</div>}
              </div>
              <div style={{ display: "flex", gap: 4 }}>
                {item.status === "failed" && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    onClick={() => void desktop.retryOutboxItem(item.seq).then(reloadNative)}
                    aria-label="Retry queued change"
                  >
                    <RotateCcw size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  onClick={() => void desktop.discardOutboxItem(item.seq).then(reloadNative)}
                  aria-label="Discard queued change"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Account & Data */}
      <section className="ios-group">
        <h2 className="ios-group-title">Account &amp; App</h2>
        <div className="ios-group-card">
          <button
            type="button"
            className="ios-row"
            onClick={() => {
              iosBridge.haptic("warning");
              onClearCache();
            }}
          >
            <span>Clear local cache</span>
            <Trash2 size={15} color="var(--text-muted)" />
          </button>
          <button
            type="button"
            className="ios-row"
            style={{ color: "var(--danger)" }}
            onClick={() => {
              iosBridge.haptic("warning");
              onLogout();
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <LogOut size={16} />
              Sign out
            </span>
          </button>
        </div>
        <p className="ios-group-footnote">
          Cadence iOS v{__CADENCE_IOS_VERSION__} (com.cadence.ios). Sideloaded with a free Apple ID: refresh every 7
          days via SideStore or AltStore.
        </p>
      </section>
    </div>
  );
}
