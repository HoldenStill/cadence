import { FormEvent, useEffect, useState } from "react";
import { Calendar, CheckSquare, X } from "lucide-react";
import { api } from "../api/client";
import { desktop, isTauriRuntime } from "../desktop/bridge";
import type { CalendarInfo, ProjectInfo } from "../types";

export function QuickAddPopup() {
  const [kind, setKind] = useState<"task" | "event">("task");
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState(() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
  });
  const [projectId, setProjectId] = useState<string>("");
  const [calendarId, setCalendarId] = useState<string>("");
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.listProjects().then(setProjects).catch(() => {});
    void api.listCalendars().then(setCalendars).catch(() => {});
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        void (isTauriRuntime() ? desktop.closeQuickAdd() : window.close());
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === "task") {
        await api.createTask({
          title: title.trim(),
          project_id: projectId ? Number(projectId) : null,
          due_date: when ? new Date(when).toISOString() : null,
        });
      } else {
        const start = new Date(when);
        const end = new Date(start.getTime() + 60 * 60 * 1000);
        await api.createEvent({
          title: title.trim(),
          start_datetime: start.toISOString(),
          end_datetime: end.toISOString(),
          calendar_id: calendarId || null,
        });
      }
      if (isTauriRuntime()) await desktop.closeQuickAdd();
      else window.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save");
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        padding: 16,
        height: "100vh",
        boxSizing: "border-box",
        background: "var(--bg-surface)",
        color: "var(--text-primary)",
        border: "1px solid var(--border-strong)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div className="segmented">
          <button
            type="button"
            className={kind === "task" ? "active" : ""}
            onClick={() => setKind("task")}
          >
            <CheckSquare size={13} style={{ marginRight: 5 }} />
            Task
          </button>
          <button
            type="button"
            className={kind === "event" ? "active" : ""}
            onClick={() => setKind("event")}
          >
            <Calendar size={13} style={{ marginRight: 5 }} />
            Event
          </button>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Close"
          onClick={() => void (isTauriRuntime() ? desktop.closeQuickAdd() : window.close())}
        >
          <X size={15} />
        </button>
      </div>

      <input
        className="input input-full"
        placeholder={kind === "task" ? "Task title…" : "Event title…"}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        autoFocus
        required
      />

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <input
          type="datetime-local"
          className="input input-full"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
        />
        {kind === "task" ? (
          <select
            className="select-compact"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">Default project</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.title}
              </option>
            ))}
          </select>
        ) : (
          <select
            className="select-compact"
            value={calendarId}
            onChange={(e) => setCalendarId(e.target.value)}
          >
            <option value="">Default calendar</option>
            {calendars
              .filter((c) => !c.read_only)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        )}
      </div>

      {error && <div className="error-text">{error}</div>}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "auto" }}>
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
          Saves offline automatically if disconnected · Esc to close
        </span>
        <button type="submit" className="btn btn-primary" disabled={busy || !title.trim()}>
          {busy ? "Saving…" : kind === "task" ? "Add Task" : "Add Event"}
        </button>
      </div>
    </form>
  );
}
