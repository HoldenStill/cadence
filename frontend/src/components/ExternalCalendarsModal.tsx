import { FormEvent, useEffect, useState } from "react";
import { AlertCircle, Plus, RefreshCw, Rss, Trash2, Upload, X } from "lucide-react";
import { api } from "../api/client";
import type {
  CalendarInfo,
  ExternalCalendarItem,
  IcsImportResult,
} from "../types";
import { EVENT_PALETTE } from "../types";

interface ExternalCalendarsModalProps {
  calendars: CalendarInfo[];
  initialTab?: "subscribe" | "import";
  onChanged: () => Promise<void>;
  onClose: () => void;
  notify: (msg: string) => void;
}

const REFRESH_OPTIONS = [
  { value: 15, label: "Every 15 min" },
  { value: 30, label: "Every 30 min" },
  { value: 60, label: "Hourly" },
  { value: 360, label: "Every 6 hours" },
  { value: 1440, label: "Daily" },
];

export function ExternalCalendarsModal({
  calendars,
  initialTab = "subscribe",
  onChanged,
  onClose,
  notify,
}: ExternalCalendarsModalProps) {
  const [tab, setTab] = useState<"subscribe" | "import">(initialTab);
  const [subs, setSubs] = useState<ExternalCalendarItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  // New subscription form
  const [subName, setSubName] = useState("");
  const [subUrl, setSubUrl] = useState("");
  const [subColor, setSubColor] = useState<string>(EVENT_PALETTE[1].hex);
  const [subRefresh, setSubRefresh] = useState(60);
  const [creating, setCreating] = useState(false);

  // One-time import form
  const writableCalendars = calendars.filter((c) => !c.read_only);
  const [targetCalId, setTargetCalId] = useState(writableCalendars[0]?.id || "");
  const [icsText, setIcsText] = useState("");
  const [importMode, setImportMode] = useState<"upsert" | "copy">("upsert");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<IcsImportResult | null>(null);

  useEffect(() => {
    setLoading(true);
    api
      .listExternalCalendars()
      .then(setSubs)
      .catch(() => notify("Failed to load subscribed calendars"))
      .finally(() => setLoading(false));
  }, [notify]);

  useEffect(() => {
    if (!targetCalId && writableCalendars[0]?.id) {
      setTargetCalId(writableCalendars[0].id);
    }
  }, [targetCalId, writableCalendars]);

  async function handleAddSubscription(e: FormEvent) {
    e.preventDefault();
    if (!subName.trim() || !subUrl.trim()) return;
    setCreating(true);
    try {
      const res = await api.createExternalCalendar({
        name: subName.trim(),
        url: subUrl.trim(),
        color_hex: subColor,
        refresh_minutes: subRefresh,
      });
      setSubs((prev) => [...prev, res.subscription]);
      setSubName("");
      setSubUrl("");
      if (res.status === "error") {
        notify(`Added "${res.subscription.name}", initial sync failed: ${res.error}`);
      } else {
        notify(`Subscribed to "${res.subscription.name}" (${res.added} events)`);
      }
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to add subscription");
    } finally {
      setCreating(false);
    }
  }

  async function handleSyncNow(sub: ExternalCalendarItem) {
    setSyncingId(sub.id);
    try {
      const res = await api.syncExternalCalendar(sub.id);
      setSubs((prev) => prev.map((s) => (s.id === sub.id ? res.subscription : s)));
      if (res.status === "error") {
        notify(`Sync failed: ${res.error}`);
      } else {
        notify(
          res.status === "not_modified"
            ? `"${sub.name}" is up to date`
            : `Synced "${sub.name}" (+${res.added} / ~${res.updated} / -${res.removed})`,
        );
        await onChanged();
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setSyncingId(null);
    }
  }

  async function handleDelete(sub: ExternalCalendarItem) {
    try {
      await api.deleteExternalCalendar(sub.id);
      setSubs((prev) => prev.filter((s) => s.id !== sub.id));
      notify(`Removed "${sub.name}"`);
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to remove subscription");
    }
  }

  async function handleFilePick(file: File | null) {
    if (!file) return;
    const text = await file.text();
    setIcsText(text);
    setImportResult(null);
  }

  async function handleImport(e: FormEvent) {
    e.preventDefault();
    if (!targetCalId || !icsText.trim()) return;
    setImporting(true);
    setImportResult(null);
    try {
      const result = await api.importIcsEvents({
        calendar_id: targetCalId,
        ics_text: icsText,
        mode: importMode,
      });
      setImportResult(result);
      notify(`Imported ${result.imported}, updated ${result.updated}`);
      await onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        style={{ maxWidth: 560, maxHeight: "88vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="External calendars and ICS import"
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Rss size={16} />
            Subscriptions &amp; .ics Import
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ padding: "10px 18px 0" }}>
          <div className="segmented" role="tablist" aria-label="External calendar mode">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "subscribe"}
              className={tab === "subscribe" ? "active" : ""}
              onClick={() => setTab("subscribe")}
            >
              <Rss size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              Subscribe URL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "import"}
              className={tab === "import" ? "active" : ""}
              onClick={() => setTab("import")}
            >
              <Upload size={13} style={{ marginRight: 5, verticalAlign: "-2px" }} />
              Import .ics
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ overflowY: "auto", flex: 1, gap: 14 }}>
          {tab === "subscribe" ? (
            <>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                Subscribed feeds mirror into dedicated read-only Radicale calendars (
                <code>ext-*</code>) so every Cadence client <strong>and</strong> your existing iOS
                Apple Calendar CalDAV account receive them automatically.
              </div>

              <form
                onSubmit={(e) => void handleAddSubscription(e)}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: 12,
                  borderRadius: 10,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-elevated)",
                }}
              >
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
                  <input
                    className="input input-full"
                    placeholder="Calendar name (e.g. US Holidays)"
                    value={subName}
                    onChange={(e) => setSubName(e.target.value)}
                    required
                  />
                  <select
                    className="select-compact"
                    value={subRefresh}
                    onChange={(e) => setSubRefresh(Number(e.target.value))}
                    aria-label="Refresh interval"
                  >
                    {REFRESH_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  className="input input-full"
                  placeholder="https://... or webcal://..."
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  required
                />
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div className="color-swatches">
                    {EVENT_PALETTE.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        className={`color-swatch ${subColor === c.hex ? "active" : ""}`}
                        style={{ background: c.hex }}
                        aria-label={c.name}
                        onClick={() => setSubColor(c.hex)}
                      />
                    ))}
                  </div>
                  <button type="submit" className="btn btn-primary" disabled={creating}>
                    <Plus size={14} />
                    {creating ? "Subscribing…" : "Add subscription"}
                  </button>
                </div>
              </form>

              {loading ? (
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Loading feeds…</div>
              ) : subs.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                  No external calendar subscriptions yet.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {subs.map((sub) => (
                    <div
                      key={sub.id}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        padding: 10,
                        borderRadius: 10,
                        border: "1px solid var(--border-subtle)",
                        background: "var(--bg-surface)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 999,
                            background: sub.color_hex,
                            flexShrink: 0,
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 13.5 }}>{sub.name}</div>
                          <div
                            style={{
                              fontSize: 11.5,
                              color: "var(--text-muted)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {sub.url}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          title="Sync now"
                          aria-label={`Sync ${sub.name}`}
                          disabled={syncingId === sub.id}
                          onClick={() => void handleSyncNow(sub)}
                        >
                          <RefreshCw size={14} className={syncingId === sub.id ? "spin-icon" : ""} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          title="Remove subscription"
                          aria-label={`Remove ${sub.name}`}
                          onClick={() => void handleDelete(sub)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)", display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <span>{sub.events_count} events</span>
                        <span>Every {sub.refresh_minutes}m</span>
                        {sub.last_synced_at && (
                          <span>Last sync: {new Date(sub.last_synced_at).toLocaleString()}</span>
                        )}
                      </div>
                      {sub.last_error && (
                        <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--danger)" }}>
                          <AlertCircle size={13} />
                          <span>{sub.last_error}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <form onSubmit={(e) => void handleImport(e)} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                One-time in-place import into an existing writable calendar. Events sync straight
                to Radicale and appear everywhere including iOS Apple Calendar.
              </div>

              <label className="field">
                <span className="field-label">Target calendar</span>
                <select
                  className="select-compact"
                  value={targetCalId}
                  onChange={(e) => setTargetCalId(e.target.value)}
                  required
                >
                  {writableCalendars.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span className="field-label">Choose .ics file</span>
                <input
                  type="file"
                  accept=".ics,text/calendar"
                  onChange={(e) => void handleFilePick(e.target.files?.[0] || null)}
                />
              </label>

              <label className="field">
                <span className="field-label">Or paste raw .ics contents</span>
                <textarea
                  className="textarea"
                  rows={5}
                  placeholder="BEGIN:VCALENDAR..."
                  value={icsText}
                  onChange={(e) => setIcsText(e.target.value)}
                />
              </label>

              <div className="field" style={{ gap: 6 }}>
                <span className="field-label">Duplicate UID handling</span>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="radio"
                    name="ics-import-mode"
                    checked={importMode === "upsert"}
                    onChange={() => setImportMode("upsert")}
                  />
                  Update existing matching events by UID (recommended)
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="radio"
                    name="ics-import-mode"
                    checked={importMode === "copy"}
                    onChange={() => setImportMode("copy")}
                  />
                  Always insert as fresh copies
                </label>
              </div>

              {importResult && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: "var(--bg-elevated)",
                    fontSize: 12.5,
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  Imported <strong>{importResult.imported}</strong> · Updated{" "}
                  <strong>{importResult.updated}</strong> · Skipped{" "}
                  <strong>{importResult.skipped}</strong>
                  {importResult.errors.length > 0 && (
                    <div style={{ marginTop: 4, color: "var(--danger)" }}>
                      {importResult.errors.slice(0, 3).join("; ")}
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={importing || !targetCalId || !icsText.trim()}
                >
                  <Upload size={14} />
                  {importing ? "Importing…" : "Import events"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
