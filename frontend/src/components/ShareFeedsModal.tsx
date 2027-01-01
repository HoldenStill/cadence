import { FormEvent, useEffect, useRef, useState } from "react";
import { Copy, Plus, RefreshCw, Share2, Trash2, X } from "lucide-react";
import { api } from "../api/client";
import type {
  CalendarInfo,
  ShareCalendarPrivacy,
  ShareFeedItem,
  SharePrivacy,
} from "../types";
import { EVENT_PALETTE } from "../types";
import { useModalA11y } from "../utils/modalA11y";
import { ColorSwatchRow } from "./ColorSwatchRow";

interface ShareFeedsModalProps {
  calendars: CalendarInfo[];
  onClose: () => void;
  notify: (msg: string) => void;
}

export function ShareFeedsModal({ calendars, onClose, notify }: ShareFeedsModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);
  const [feeds, setFeeds] = useState<ShareFeedItem[]>([]);
  const [confirmRotateId, setConfirmRotateId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [colorHex, setColorHex] = useState<string>(EVENT_PALETTE[0].hex);
  const [defaultPrivacy, setDefaultPrivacy] = useState<SharePrivacy>("full");

  useEffect(() => {
    api
      .listShares()
      .then(setFeeds)
      .catch(() => notify("Failed to load share feeds"));
  }, [notify]);

  function feedUrl(token: string): string {
    return `${window.location.origin}/share/${token}.ics`;
  }

  async function handleCopy(token: string) {
    const url = feedUrl(token);
    try {
      await navigator.clipboard.writeText(url);
      notify("Share URL copied");
    } catch {
      window.prompt("Copy this subscription URL:", url);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const created = await api.createShare({
      name: trimmed,
      color_hex: colorHex,
      default_privacy: defaultPrivacy,
      calendars: calendars.map((c) => ({ calendar_id: c.id, privacy: "inherit" })),
    });
    setFeeds((prev) => [...prev, created]);
    setName("");
    setCreating(false);
    notify(`Created share feed "${created.name}"`);
  }

  async function handleToggleCalendar(feed: ShareFeedItem, calId: string) {
    const exists = feed.calendars.some((c) => c.calendar_id === calId);
    const next = exists
      ? feed.calendars.filter((c) => c.calendar_id !== calId)
      : [...feed.calendars, { calendar_id: calId, privacy: "inherit" as ShareCalendarPrivacy }];
    const updated = await api.updateShare(feed.id, { calendars: next });
    setFeeds((prev) => prev.map((f) => (f.id === feed.id ? updated : f)));
  }

  async function handleSetCalendarPrivacy(
    feed: ShareFeedItem,
    calId: string,
    privacy: ShareCalendarPrivacy,
  ) {
    const next = feed.calendars.map((c) =>
      c.calendar_id === calId ? { ...c, privacy } : c,
    );
    const updated = await api.updateShare(feed.id, { calendars: next });
    setFeeds((prev) => prev.map((f) => (f.id === feed.id ? updated : f)));
  }

  async function handleDefaultPrivacy(feed: ShareFeedItem, privacy: SharePrivacy) {
    const updated = await api.updateShare(feed.id, { default_privacy: privacy });
    setFeeds((prev) => prev.map((f) => (f.id === feed.id ? updated : f)));
  }

  async function handleToggleEnabled(feed: ShareFeedItem) {
    const updated = await api.updateShare(feed.id, { enabled: !feed.enabled });
    setFeeds((prev) => prev.map((f) => (f.id === feed.id ? updated : f)));
  }

  async function handleRegenerate(feed: ShareFeedItem) {
    try {
      const updated = await api.regenerateShare(feed.id);
      setFeeds((prev) => prev.map((f) => (f.id === feed.id ? updated : f)));
      setConfirmRotateId(null);
      notify("Subscription URL rotated (old link revoked)");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to rotate URL");
    }
  }

  async function handleDelete(feed: ShareFeedItem) {
    await api.deleteShare(feed.id);
    setFeeds((prev) => prev.filter((f) => f.id !== feed.id));
    notify(`Deleted "${feed.name}"`);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        style={{ maxWidth: 560 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Shared calendar feeds"
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Share2 size={16} />
            Shared read-only feeds
          </span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: "65vh", overflowY: "auto" }}>
          <div style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
            Create consolidated read-only <code>.ics</code> links for Apple Calendar, Google Calendar, or Outlook. Choose exactly which calendars are included and override privacy per calendar.
          </div>

          {feeds.map((feed) => (
            <div
              key={feed.id}
              style={{
                border: "1px solid var(--border-subtle)",
                borderRadius: 8,
                padding: 12,
                background: "var(--bg-canvas)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                opacity: feed.enabled ? 1 : 0.6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="project-dot" style={{ background: feed.color_hex || "#5B8DEF" }} />
                  <strong style={{ fontSize: 13.5 }}>{feed.name}</strong>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <select
                    className="select-compact"
                    style={{ height: 26, fontSize: 12 }}
                    value={feed.default_privacy}
                    onChange={(e) => void handleDefaultPrivacy(feed, e.target.value as SharePrivacy)}
                    aria-label="Default privacy"
                  >
                    <option value="full">Default: Full details</option>
                    <option value="busy">Default: Busy only</option>
                  </select>
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 26, fontSize: 12 }}
                    onClick={() => void handleToggleEnabled(feed)}
                  >
                    {feed.enabled ? "Disable" : "Enable"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 26, height: 26 }}
                    onClick={() => void handleDelete(feed)}
                    aria-label="Delete share feed"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="input"
                  style={{ flex: 1, fontSize: 12 }}
                  readOnly
                  value={feedUrl(feed.token)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 30 }}
                  onClick={() => void handleCopy(feed.token)}
                >
                  <Copy size={13} /> Copy
                </button>
                <button
                  type="button"
                  className="btn btn-icon"
                  title="Regenerate URL (revokes old link)"
                  aria-label={`Regenerate URL for ${feed.name}`}
                  onClick={() =>
                    setConfirmRotateId((cur) => (cur === feed.id ? null : feed.id))
                  }
                >
                  <RefreshCw size={13} />
                </button>
              </div>
              {confirmRotateId === feed.id && (
                <div className="preview-box" style={{ borderColor: "var(--danger)", color: "var(--danger)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12 }}>
                    Revoke the old link? Existing subscribers will stop syncing until updated.
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => setConfirmRotateId(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => void handleRegenerate(feed)}
                    >
                      Rotate URL
                    </button>
                  </div>
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {calendars.map((cal) => {
                  const entry = feed.calendars.find((c) => c.calendar_id === cal.id);
                  const included = Boolean(entry);
                  return (
                    <div
                      key={cal.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        fontSize: 12.5,
                        padding: "3px 4px",
                      }}
                    >
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={() => void handleToggleCalendar(feed, cal.id)}
                        />
                        <span className="project-dot" style={{ background: cal.color_hex || "#5B8DEF" }} />
                        <span>{cal.name}</span>
                      </label>
                      {included && (
                        <select
                          className="select-compact"
                          style={{ height: 24, fontSize: 11.5 }}
                          value={entry?.privacy || "inherit"}
                          onChange={(e) =>
                            void handleSetCalendarPrivacy(
                              feed,
                              cal.id,
                              e.target.value as ShareCalendarPrivacy,
                            )
                          }
                        >
                          <option value="inherit">Use default</option>
                          <option value="full">Full details</option>
                          <option value="busy">Busy only</option>
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {creating ? (
            <form
              onSubmit={handleCreate}
              style={{
                border: "1px dashed var(--border-strong)",
                borderRadius: 8,
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <input
                type="text"
                className="input input-full"
                placeholder="Feed name (e.g., Partner, Family, Work Free/Busy)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                required
              />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <ColorSwatchRow selectedHex={colorHex} onSelect={setColorHex} size={20} />
                <select
                  className="select-compact"
                  value={defaultPrivacy}
                  onChange={(e) => setDefaultPrivacy(e.target.value as SharePrivacy)}
                >
                  <option value="full">Full details</option>
                  <option value="busy">Busy only</option>
                </select>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="btn" onClick={() => setCreating(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Create feed
                </button>
              </div>
            </form>
          ) : (
            <button type="button" className="btn" onClick={() => setCreating(true)}>
              <Plus size={14} /> New share feed
            </button>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
