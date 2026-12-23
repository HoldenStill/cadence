import { useCallback, useEffect, useState } from "react";
import {
  Download,
  FolderArchive,
  HardDrive,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import {
  desktop,
  formatBytes,
  openFileDialog,
  saveFileDialog,
  type DesktopSettings,
  type LocalBackendStatus,
  type OutboxItem,
  type ProfilesStore,
  type SyncLogEntry,
  type SyncStatusSnapshot,
} from "../desktop/bridge";
import { LocalBackendConfirmModal } from "./LocalBackendConfirmModal";

interface DesktopSettingsPanelProps {
  notify: (msg: string) => void;
  onProfileSwitched: () => void;
}

export function DesktopSettingsPanel({ notify, onProfileSwitched }: DesktopSettingsPanelProps) {
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [profiles, setProfiles] = useState<ProfilesStore>({ active_profile_id: null, profiles: [] });
  const [syncStatus, setSyncStatus] = useState<SyncStatusSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [backendStatus, setBackendStatus] = useState<LocalBackendStatus | null>(null);
  const [backendLogs, setBackendLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [showConfirmPack, setShowConfirmPack] = useState(false);
  const [addingProfile, setAddingProfile] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newSelfSigned, setNewSelfSigned] = useState(false);
  const [busyBackend, setBusyBackend] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const reloadAll = useCallback(async () => {
    const [s, p, st, ob, lg, bs] = await Promise.all([
      desktop.getSettings(),
      desktop.listProfiles(),
      desktop.getSyncStatus(),
      desktop.listOutbox(),
      desktop.listSyncLogs(),
      desktop.getLocalBackendStatus(),
    ]);
    setSettings(s);
    setProfiles(p);
    setSyncStatus(st);
    setOutbox(ob);
    setLogs(lg);
    setBackendStatus(bs);
  }, []);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  async function updateDesktopSetting<K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) {
    if (!settings) return;
    const next = { ...settings, [key]: value };
    setSettings(next);
    try {
      const saved = await desktop.saveSettings(next);
      setSettings(saved);
    } catch (err) {
      setSettings(settings);
      notify(err instanceof Error ? err.message : "Failed to save desktop setting");
    }
  }

  async function handleAddProfile() {
    if (!newUrl.trim()) return;
    try {
      const updated = await desktop.upsertProfile({
        name: newName.trim() || newUrl.trim(),
        kind: "remote",
        url: newUrl.trim(),
        allow_self_signed_tls: newSelfSigned,
        activate: false,
      });
      setProfiles(updated);
      setNewName("");
      setNewUrl("");
      setNewSelfSigned(false);
      setAddingProfile(false);
      notify("Profile saved");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to save profile");
    }
  }

  async function handleSwitchProfile(id: string) {
    try {
      const updated = await desktop.switchProfile(id);
      setProfiles(updated);
      await reloadAll();
      notify("Switched profile");
      onProfileSwitched();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to switch profile");
    }
  }

  async function handleStartBackend() {
    setBusyBackend(true);
    try {
      const st = await desktop.startLocalBackend();
      setBackendStatus(st);
      await reloadAll();
      notify("Local backend started");
      onProfileSwitched();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to start local backend");
    } finally {
      setBusyBackend(false);
    }
  }

  async function handleStopBackend() {
    setBusyBackend(true);
    try {
      const st = await desktop.stopLocalBackend();
      setBackendStatus(st);
      notify("Local backend stopped (memory reclaimed)");
    } finally {
      setBusyBackend(false);
    }
  }

  async function handleRemovePack() {
    setBusyBackend(true);
    try {
      const st = await desktop.removeBackendPack(false);
      setBackendStatus(st);
      notify("Local backend pack removed (local data kept safely)");
    } finally {
      setBusyBackend(false);
    }
  }

  async function handleExport() {
    const out = await saveFileDialog("cadence-export.cadence-bundle.zip");
    if (!out) return;
    try {
      const stats = await desktop.exportBundle(out);
      notify(`Exported ${stats.tasks} tasks, ${stats.events} events`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Export failed");
    }
  }

  async function handleImport() {
    const inp = await openFileDialog([{ name: "Cadence Bundle", extensions: ["zip"] }]);
    if (!inp) return;
    try {
      const stats = await desktop.importBundle(inp);
      notify(`Imported ${stats.tasks} tasks, ${stats.events} events`);
      onProfileSwitched();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Import failed");
    }
  }

  async function handleCheckUpdates() {
    setCheckingUpdate(true);
    try {
      const upd = await desktop.checkForUpdates();
      if (upd?.available) {
        notify(`Update ${upd.version} available`);
        await upd.downloadAndInstall();
      } else {
        notify("You're on the latest version");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not check updates");
    } finally {
      setCheckingUpdate(false);
    }
  }

  if (!settings) {
    return <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading desktop settings…</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Server Profiles */}
      <section className="field">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="field-label">Server Profiles</span>
          <button type="button" className="btn btn-ghost" onClick={() => setAddingProfile((v) => !v)}>
            <Plus size={13} /> Add URL
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {profiles.profiles.map((p) => {
            const active = p.id === profiles.active_profile_id;
            return (
              <div
                key={p.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: `1px solid ${active ? "var(--accent-primary)" : "var(--border-subtle)"}`,
                  background: "var(--bg-elevated)",
                  fontSize: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>
                    {p.name}{" "}
                    <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>
                      ({p.kind}) {active ? "· Active" : ""}
                    </span>
                  </div>
                  <div style={{ color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {p.url}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  {!active && (
                    <button type="button" className="btn" onClick={() => void handleSwitchProfile(p.id)}>
                      Switch
                    </button>
                  )}
                  {profiles.profiles.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      aria-label="Delete profile"
                      onClick={() => void desktop.deleteProfile(p.id).then(setProfiles)}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {addingProfile && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
            <input
              className="input input-full"
              placeholder="Profile name (e.g. Work)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <input
              className="input input-full"
              placeholder="https://cadence.example.com"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
            />
            <label style={{ display: "flex", gap: 6, fontSize: 12, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={newSelfSigned}
                onChange={(e) => setNewSelfSigned(e.target.checked)}
              />
              Allow self-signed TLS cert
            </label>
            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setAddingProfile(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void handleAddProfile()}>
                Save profile
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Opt-In Local Backend */}
      <section className="field">
        <span className="field-label">Standalone Local Backend (Opt-In)</span>
        <div
          style={{
            padding: 10,
            borderRadius: 8,
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>
              <HardDrive size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              Status: <strong>{backendStatus?.state || "not_installed"}</strong>
              {backendStatus?.installed && backendStatus.disk_bytes > 0
                ? ` · ${formatBytes(backendStatus.disk_bytes)} on disk`
                : ""}
            </span>
          </div>
          {backendStatus?.error && <div className="error-text">{backendStatus.error}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {!backendStatus?.installed ? (
              <button type="button" className="btn btn-primary" onClick={() => setShowConfirmPack(true)}>
                <Download size={13} /> Enable / Install Local Backend…
              </button>
            ) : (
              <>
                {backendStatus.state === "running" ? (
                  <button type="button" className="btn" disabled={busyBackend} onClick={() => void handleStopBackend()}>
                    <Square size={13} /> Stop Local Backend
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" disabled={busyBackend} onClick={() => void handleStartBackend()}>
                    <Play size={13} /> Start Local Mode
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void desktop.getLocalBackendLogs().then(setBackendLogs);
                    setShowLogs((v) => !v);
                  }}
                >
                  Logs
                </button>
                <button type="button" className="btn btn-danger" disabled={busyBackend} onClick={() => void handleRemovePack()}>
                  <Trash2 size={13} /> Remove Pack
                </button>
              </>
            )}
          </div>
          {backendStatus?.installed && (
            <div style={{ display: "flex", gap: 14, fontSize: 12 }}>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={settings.local_expose_caldav}
                  onChange={(e) => void updateDesktopSetting("local_expose_caldav", e.target.checked)}
                />
                Expose loopback CalDAV
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={settings.local_expose_mcp}
                  onChange={(e) => void updateDesktopSetting("local_expose_mcp", e.target.checked)}
                />
                Expose loopback /mcp
              </label>
            </div>
          )}
          {showLogs && backendLogs.length > 0 && (
            <pre
              style={{
                maxHeight: 120,
                overflow: "auto",
                margin: 0,
                padding: 8,
                background: "var(--bg-input)",
                borderRadius: 6,
                fontSize: 11,
              }}
            >
              {backendLogs.join("\n")}
            </pre>
          )}
        </div>
      </section>

      {/* Sync Queue & Error Log */}
      <section className="field">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="field-label">
            Offline Sync Queue ({syncStatus?.pending ?? 0} pending · {syncStatus?.failed ?? 0} failed)
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void desktop.triggerSync();
              window.setTimeout(() => void reloadAll(), 500);
            }}
          >
            <RefreshCw size={13} /> Replay Now
          </button>
        </div>
        {outbox.length === 0 ? (
          <span className="settings-hint">All offline changes are synced.</span>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 140, overflow: "auto" }}>
            {outbox.map((item) => (
              <div
                key={item.seq}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  fontSize: 11,
                  padding: "5px 8px",
                  borderRadius: 6,
                  background: "var(--bg-elevated)",
                }}
              >
                <div>
                  <strong>{item.op_type}</strong> · {item.status}
                  {item.last_error ? ` — ${item.last_error}` : ""}
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  {item.status === "failed" && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      title="Retry"
                      onClick={() => void desktop.retryOutboxItem(item.seq).then(reloadAll)}
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    title="Discard"
                    onClick={() => void desktop.discardOutboxItem(item.seq).then(reloadAll)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {logs.length > 0 && (
          <details style={{ fontSize: 11, color: "var(--text-muted)" }}>
            <summary style={{ cursor: "pointer" }}>Recent sync log ({logs.length})</summary>
            <div style={{ maxHeight: 100, overflow: "auto", marginTop: 4 }}>
              {logs.slice(0, 20).map((l) => (
                <div key={l.id}>
                  [{l.level}] {l.op_type}: {l.message}
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Export / Import */}
      <section className="field">
        <span className="field-label">Profile Portability (One-Way Bundle)</span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => void handleExport()}>
            <Upload size={13} /> Export Bundle…
          </button>
          <button type="button" className="btn" onClick={() => void handleImport()}>
            <FolderArchive size={13} /> Import Bundle…
          </button>
        </div>
      </section>

      {/* Tray, Shortcut, Notifications, Updates */}
      <section className="field" style={{ gap: 8 }}>
        <span className="field-label">Window, Shortcut &amp; Reminders</span>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={settings.close_to_tray}
            onChange={(e) => void updateDesktopSetting("close_to_tray", e.target.checked)}
          />
          Close to tray (destroys window to drop idle RAM to ~5–10 MB)
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 8, alignItems: "center" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={settings.quick_add_enabled}
              onChange={(e) => void updateDesktopSetting("quick_add_enabled", e.target.checked)}
            />
            Quick-add shortcut
          </label>
          <input
            className="input input-full"
            value={settings.quick_add_shortcut}
            onChange={(e) => void updateDesktopSetting("quick_add_shortcut", e.target.value)}
            placeholder="CommandOrControl+Shift+Space"
          />
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={settings.notifications_enabled}
            onChange={(e) => void updateDesktopSetting("notifications_enabled", e.target.checked)}
          />
          Desktop reminders (runs in background even when window is closed)
        </label>

        {settings.notifications_enabled && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, paddingLeft: 20 }}>
            <label className="field">
              <span className="settings-hint">Event lead time (min)</span>
              <input
                type="number"
                min={0}
                max={120}
                className="input input-full"
                value={settings.event_lead_minutes}
                onChange={(e) =>
                  void updateDesktopSetting("event_lead_minutes", Math.max(0, Number(e.target.value) || 0))
                }
              />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 18 }}>
              <input
                type="checkbox"
                checked={settings.task_due_reminders}
                onChange={(e) => void updateDesktopSetting("task_due_reminders", e.target.checked)}
              />
              Task due reminders
            </label>
          </div>
        )}
      </section>

      <section className="field">
        <span className="field-label">Updates</span>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={settings.auto_check_updates}
              onChange={(e) => void updateDesktopSetting("auto_check_updates", e.target.checked)}
            />
            Auto-check updates
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={settings.auto_download_updates}
              onChange={(e) => void updateDesktopSetting("auto_download_updates", e.target.checked)}
            />
            Auto-download
          </label>
          <button
            type="button"
            className="btn"
            disabled={checkingUpdate}
            onClick={() => void handleCheckUpdates()}
          >
            {checkingUpdate ? "Checking…" : "Check for Updates"}
          </button>
        </div>
      </section>

      {showConfirmPack && (
        <LocalBackendConfirmModal
          notify={notify}
          onClose={() => setShowConfirmPack(false)}
          onInstalled={() => {
            setShowConfirmPack(false);
            void reloadAll();
          }}
        />
      )}
    </div>
  );
}
