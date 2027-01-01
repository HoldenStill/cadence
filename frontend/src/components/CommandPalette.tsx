import { useMemo, useRef, useState } from "react";
import { CalendarDays, CheckSquare, Search, X, Zap } from "lucide-react";
import type { AppMode, CalendarEventItem, CalendarViewMode, TaskItem } from "../types";
import { matchesFuzzy } from "../utils/fuzzy";
import { useModalA11y } from "../utils/modalA11y";

export interface CommandPaletteAction {
  type: string;
  mode?: AppMode;
  view?: CalendarViewMode;
  event?: CalendarEventItem;
  task?: TaskItem;
}

interface CommandPaletteProps {
  events: CalendarEventItem[];
  tasks: TaskItem[];
  variant?: "modal" | "page";
  onClose: () => void;
  onAction: (action: CommandPaletteAction) => void;
}

interface SearchEntry {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function CommandPalette({
  events,
  tasks,
  variant = "modal",
  onClose,
  onAction,
}: CommandPaletteProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(variant === "modal", modalRef, onClose);
  const [query, setQuery] = useState("");
  const q = query.trim();

  const { actionItems, taskItems, eventItems } = useMemo(() => {
    const base: SearchEntry[] = [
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
      { id: "shortcuts", label: "Keyboard shortcuts & gestures", hint: "?", run: () => onAction({ type: "shortcuts" }) },
      { id: "settings", label: "Open Settings", hint: "", run: () => onAction({ type: "mode", mode: "settings" }) },
      { id: "logout", label: "Sign out", hint: "", run: () => onAction({ type: "logout" }) },
    ];

    const matchedActions = q
      ? base
          .map((item) => ({ item, score: matchesFuzzy(q, [item.label]) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .map((x) => x.item)
      : base;

    const matchedTasks: SearchEntry[] = tasks
      .map((t) => ({
        t,
        score: q ? matchesFuzzy(q, [t.title, t.description, ...t.labels]) : 1,
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, q ? 30 : 12)
      .map(({ t }) => ({
        id: `task-${t.id}`,
        label: t.title,
        hint: t.done ? "Done" : t.due_date ? t.due_date.slice(0, 10) : "",
        run: () => onAction({ type: "select-task", task: t }),
      }));

    const matchedEvents: SearchEntry[] = events
      .map((e) => ({
        e,
        score: q ? matchesFuzzy(q, [e.title, e.location, e.description]) : 1,
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, q ? 30 : 12)
      .map(({ e }) => ({
        id: `ev-${e.uid}-${e.start}`,
        label: e.title,
        hint: e.start.slice(0, 10),
        run: () => onAction({ type: "select-event", event: e }),
      }));

    return {
      actionItems: matchedActions,
      taskItems: matchedTasks,
      eventItems: matchedEvents,
    };
  }, [q, tasks, events, onAction]);

  const totalCount = actionItems.length + taskItems.length + eventItems.length;

  const renderSection = (
    title: string,
    icon: React.ReactNode,
    entries: SearchEntry[],
    shouldCloseOnSelect: boolean,
  ) => {
    if (entries.length === 0) return null;
    return (
      <div className="search-section">
        <div className="search-section-header">
          {icon}
          <span>{title}</span>
        </div>
        {entries.map((item) => (
          <button
            key={item.id}
            type="button"
            className="cmd-item"
            onClick={() => {
              item.run();
              if (shouldCloseOnSelect) onClose();
            }}
          >
            <span className="search-item-label">{item.label}</span>
            {item.hint && <span className="kbd tabular">{item.hint}</span>}
          </button>
        ))}
      </div>
    );
  };

  if (variant === "page") {
    return (
      <section className="search-page" aria-label="Search events, tasks, and actions">
        <div className="search-page-bar">
          <div className="search-page-input-wrap">
            <Search size={16} className="search-page-icon" aria-hidden="true" />
            <input
              type="search"
              className="search-page-input"
              placeholder="Search tasks, events, or actions..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
            {query && (
              <button
                type="button"
                className="btn btn-ghost btn-icon search-clear-btn"
                onClick={() => setQuery("")}
                aria-label="Clear search"
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>
        <div className="search-page-results">
          {renderSection("Tasks", <CheckSquare size={12} />, taskItems, false)}
          {renderSection("Events", <CalendarDays size={12} />, eventItems, false)}
          {renderSection("Quick actions", <Zap size={12} />, actionItems, false)}
          {totalCount === 0 && (
            <div className="empty-state">
              <Search size={28} style={{ opacity: 0.4 }} />
              <div>No matching tasks, events, or actions.</div>
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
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
        <div className="modal-body" style={{ maxHeight: 380, overflowY: "auto", gap: 8 }}>
          {renderSection("Quick actions", <Zap size={12} />, actionItems, true)}
          {renderSection("Tasks", <CheckSquare size={12} />, taskItems, true)}
          {renderSection("Events", <CalendarDays size={12} />, eventItems, true)}
          {totalCount === 0 && (
            <div style={{ color: "var(--text-muted)", padding: 8, fontSize: 13 }}>
              No matching commands or items.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
