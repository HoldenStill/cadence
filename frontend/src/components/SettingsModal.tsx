import { Share2, X } from "lucide-react";
import type { UISettings } from "../types";

interface SettingsModalProps {
  settings: UISettings;
  onUpdate: (updates: Partial<UISettings>) => void;
  onOpenShares: () => void;
  onLogout: () => void;
  onClose: () => void;
}

const COMMON_TIMEZONES = [
  "America/Chicago",
  "America/New_York",
  "America/Denver",
  "America/Los_Angeles",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
];

export function SettingsModal({
  settings,
  onUpdate,
  onOpenShares,
  onLogout,
  onClose,
}: SettingsModalProps) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="modal-header">
          <span>Settings</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">Theme</span>
            <select
              className="select-compact"
              value={settings.theme}
              onChange={(e) => onUpdate({ theme: e.target.value as "dark" | "light" })}
            >
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </label>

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

          <label className="field">
            <span className="field-label">Subtask display</span>
            <select
              className="select-compact"
              value={settings.task_view_mode}
              onChange={(e) => onUpdate({ task_view_mode: e.target.value as "tree" | "flat" })}
            >
              <option value="tree">Tree view (nested subtasks)</option>
              <option value="flat">Flat list</option>
            </select>
          </label>
          <div className="field">
            <span className="field-label">Calendar sharing</span>
            <button type="button" className="btn" onClick={onOpenShares}>
              <Share2 size={14} />
              Manage shared read-only feeds
            </button>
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
      </div>
    </div>
  );
}
