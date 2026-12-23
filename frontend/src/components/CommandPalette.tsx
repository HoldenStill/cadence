import { useMemo, useState } from "react";
import { X } from "lucide-react";
import type { AppMode, CalendarEventItem, CalendarViewMode, TaskItem } from "../types";

interface CommandPaletteProps {
  events: CalendarEventItem[];
  tasks: TaskItem[];
  onClose: () => void;
  onAction: (action: {
    type: string;
    mode?: AppMode;
    view?: CalendarViewMode;
    event?: CalendarEventItem;
    task?: TaskItem;
  }) => void;
}

export function CommandPalette({ events, tasks, onClose, onAction }: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  const items = useMemo(() => {
    const base = [
      { id: "mode-cal", label: "Open Calendar workspace", hint: "1", run: () => onAction({ type: "mode", mode: "calendar" }) },
      { id: "mode-tasks", label: "Open Tasks workspace", hint: "2", run: () => onAction({ type: "mode", mode: "tasks" }) },
      { id: "new-event", label: "Create new event", hint: "N", run: () => onAction({ type: "new-event" }) },
      { id: "today", label: "Jump to Today", hint: "T", run: () => onAction({ type: "today" }) },
      { id: "day", label: "Switch to Day view", hint: "D", run: () => onAction({ type: "view", view: "timeGridDay" }) },
      { id: "3day", label: "Switch to 3-Day view", hint: "3", run: () => onAction({ type: "view", view: "timeGrid3Day" }) },
      { id: "week", label: "Switch to Week view", hint: "W", run: () => onAction({ type: "view", view: "timeGridWeek" }) },
      { id: "month", label: "Switch to Month view", hint: "M", run: () => onAction({ type: "view", view: "dayGridMonth" }) },
      { id: "agenda", label: "Switch to Agenda view", hint: "A", run: () => onAction({ type: "view", view: "agenda" }) },
      { id: "theme", label: "Toggle dark / light theme", hint: "", run: () => onAction({ type: "theme" }) },
    ];
    const taskItems = tasks.slice(0, 12).map((t) => ({
      id: `task-${t.id}`,
      label: `Task: ${t.title}`,
      hint: t.done ? "Done" : "",
      run: () => onAction({ type: "select-task", task: t }),
    }));
    const eventItems = events.slice(0, 12).map((e) => ({
      id: `ev-${e.uid}-${e.start}`,
      label: `Event: ${e.title}`,
      hint: e.start.slice(0, 10),
      run: () => onAction({ type: "select-event", event: e }),
    }));
    const all = [...base, ...taskItems, ...eventItems];
    const q = query.trim().toLowerCase();
    return q ? all.filter((item) => item.label.toLowerCase().includes(q)) : all;
  }, [query, tasks, events, onAction]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="modal-header cmd-header">
          <input
            type="text"
            className="cmd-input"
            placeholder="Type a command or search events and tasks..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close"
            style={{ flexShrink: 0 }}
          >
            <X size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ maxHeight: 340, overflowY: "auto", gap: 4 }}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="cmd-item"
              onClick={() => {
                item.run();
                onClose();
              }}
            >
              <span>{item.label}</span>
              {item.hint && <span className="kbd tabular">{item.hint}</span>}
            </button>
          ))}
          {items.length === 0 && (
            <div style={{ color: "var(--text-muted)", padding: 8, fontSize: 13 }}>
              No matching commands or items.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
