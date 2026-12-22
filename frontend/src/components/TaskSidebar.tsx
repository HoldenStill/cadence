import { FormEvent, useEffect, useRef, useState } from "react";
import { Draggable } from "@fullcalendar/interaction";
import { Check, Clock, Link2, Pencil, Plus, Star, Trash2, X } from "lucide-react";
import type { CalendarInfo, ProjectInfo, TaskItem } from "../types";
import { EVENT_PALETTE } from "../types";
import { formatEstimate, minutesToDuration } from "../utils/rrule";

interface TaskSidebarProps {
  className?: string;
  calendars: CalendarInfo[];
  hiddenCalendars: string[];
  onToggleCalendar: (id: string) => void;
  onCreateCalendar: (name: string, colorHex: string) => Promise<void>;
  onUpdateCalendar: (id: string, name: string, colorHex: string) => Promise<void>;
  onDeleteCalendar: (id: string) => Promise<void>;
  projects: ProjectInfo[];
  selectedProjectId: number | null;
  onSelectProject: (id: number | null) => void;
  showDone: boolean;
  onToggleShowDone: () => void;
  tasks: TaskItem[];
  onQuickAddTask: (title: string) => Promise<void>;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onSelectTask: (task: TaskItem) => void;
}

export function TaskSidebar({
  className = "",
  calendars,
  hiddenCalendars,
  onToggleCalendar,
  onCreateCalendar,
  onUpdateCalendar,
  onDeleteCalendar,
  projects,
  selectedProjectId,
  onSelectProject,
  showDone,
  onToggleShowDone,
  tasks,
  onQuickAddTask,
  onToggleTaskDone,
  onSelectTask,
}: TaskSidebarProps) {
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [addingCal, setAddingCal] = useState(false);
  const [newCalName, setNewCalName] = useState("");
  const [newCalColor, setNewCalColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [editingCal, setEditingCal] = useState<CalendarInfo | null>(null);
  const [editCalName, setEditCalName] = useState("");
  const [editCalColor, setEditCalColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [confirmDeleteCal, setConfirmDeleteCal] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const draggable = new Draggable(el, {
      itemSelector: ".fc-draggable-task",
      eventData: (eventEl) => {
        const taskId = eventEl.getAttribute("data-task-id");
        const title = eventEl.getAttribute("data-task-title") || "Task";
        const est = Number(eventEl.getAttribute("data-task-estimate") || 0);
        return {
          title,
          duration: minutesToDuration(est),
          create: false,
          extendedProps: {
            sourceTaskId: taskId ? Number(taskId) : undefined,
          },
        };
      },
    });
    return () => draggable.destroy();
  }, []);

  async function handleAddTask(e: FormEvent) {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (!trimmed) return;
    setNewTaskTitle("");
    await onQuickAddTask(trimmed);
  }

  async function handleAddCalendar(e: FormEvent) {
    e.preventDefault();
    const trimmed = newCalName.trim();
    if (!trimmed) return;
    await onCreateCalendar(trimmed, newCalColor);
    setNewCalName("");
    setAddingCal(false);
  }

  return (
    <aside className={`sidebar ${className}`}>
      <div className="sidebar-section">
        <div className="sidebar-header">
          <span>Calendars</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            style={{ width: 22, height: 22 }}
            onClick={() => setAddingCal((v) => !v)}
            aria-label="Add calendar"
            title="Add calendar"
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="calendar-list">
          {calendars.map((cal) => {
            const visible = !hiddenCalendars.includes(cal.id);
            const color = cal.color_hex || "#5B8DEF";
            return (
              <div
                key={cal.id}
                className="calendar-row"
                role="checkbox"
                aria-checked={visible}
                tabIndex={0}
                onClick={() => onToggleCalendar(cal.id)}
                onKeyDown={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    onToggleCalendar(cal.id);
                  }
                }}
              >
                <span
                  className="cal-swatch"
                  style={{
                    background: visible ? color : "transparent",
                    borderColor: color,
                  }}
                >
                  {visible && <Check size={10} strokeWidth={3} />}
                </span>
                <span style={{ flex: 1, fontSize: 13 }}>{cal.name}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon row-hover-action"
                  style={{ width: 22, height: 22 }}
                  aria-label={`Edit calendar ${cal.name}`}
                  title={`Edit ${cal.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingCal(cal);
                    setEditCalName(cal.name);
                    setEditCalColor(cal.color_hex || EVENT_PALETTE[0].hex);
                    setConfirmDeleteCal(false);
                  }}
                >
                  <Pencil size={12} />
                </button>
              </div>
            );
          })}
          {calendars.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              No calendars yet. Create one above.
            </div>
          )}
        </div>

        {addingCal && (
          <form onSubmit={handleAddCalendar} style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              type="text"
              className="input input-full"
              placeholder="Calendar name"
              value={newCalName}
              onChange={(e) => setNewCalName(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 5, alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", gap: 4 }}>
                {EVENT_PALETTE.slice(0, 6).map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    aria-label={c.name}
                    className={`swatch-btn ${newCalColor === c.hex ? "selected" : ""}`}
                    style={{ width: 18, height: 18, background: c.hex }}
                    onClick={() => setNewCalColor(c.hex)}
                  />
                ))}
              </div>
              <button type="submit" className="btn btn-primary" style={{ height: 26, fontSize: 12 }}>
                Add
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="sidebar-section-grow">
        <div className="sidebar-header">
          <span>Tasks</span>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 400, cursor: "pointer" }}>
            <input type="checkbox" checked={showDone} onChange={onToggleShowDone} />
            <span>Done</span>
          </label>
        </div>

        <div className="task-controls">
          <select
            className="select-compact"
            style={{ flex: 1 }}
            value={selectedProjectId === null ? "" : String(selectedProjectId)}
            onChange={(e) => onSelectProject(e.target.value ? Number(e.target.value) : null)}
            aria-label="Filter by project"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        <div className="task-list" ref={listRef}>
          {tasks.map((task) => (
            <div
              key={task.id}
              className={`task-card fc-draggable-task ${task.done ? "done" : ""}`}
              data-task-id={String(task.id)}
              data-task-title={task.title}
              data-task-estimate={String(task.estimate_minutes || 60)}
              onClick={() => onSelectTask(task)}
            >
              <button
                type="button"
                className={`task-check ${task.done ? "checked" : ""}`}
                aria-label={task.done ? `Reopen ${task.title}` : `Complete ${task.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void onToggleTaskDone(task);
                }}
              >
                {task.done && <Check size={11} strokeWidth={3} />}
              </button>
              <div className="task-body">
                <div className="task-title" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  {task.is_favorite && (
                    <Star size={11} fill="#D99A3B" color="#D99A3B" style={{ flexShrink: 0 }} />
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{task.title}</span>
                </div>
                {(task.due_date || task.estimate_minutes || task.subtasks.length > 0 || task.linked_events.length > 0) && (
                  <div className="task-meta tabular">
                    {task.due_date && <span>Due {task.due_date.slice(0, 10)}</span>}
                    {task.estimate_minutes ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                        <Clock size={10} />
                        {formatEstimate(task.estimate_minutes)}
                      </span>
                    ) : null}
                    {task.subtasks.length > 0 && (
                      <span>
                        {task.subtasks.filter((s) => s.done).length}/{task.subtasks.length}
                      </span>
                    )}
                    {task.linked_events.length > 0 && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                        <Link2 size={10} />
                        {task.linked_events.length}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {tasks.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: 12.5, padding: "10px 4px" }}>
              No tasks here. Add one below or drag any task onto the calendar to time-block it.
            </div>
          )}
        </div>

        <form className="quick-add-form" onSubmit={handleAddTask}>
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder="Add a task..."
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            aria-label="New task title"
          />
          <button type="submit" className="btn btn-primary btn-icon" aria-label="Add task">
            <Plus size={15} />
          </button>
        </form>
      </div>

      {editingCal && (
        <div className="modal-backdrop" onClick={() => setEditingCal(null)}>
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Edit calendar"
          >
            <div className="modal-header">
              <span>Edit calendar</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setEditingCal(null)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editCalName.trim()) return;
                await onUpdateCalendar(editingCal.id, editCalName.trim(), editCalColor);
                setEditingCal(null);
              }}
            >
              <div className="modal-body">
                <label className="field">
                  <span className="field-label">Calendar name</span>
                  <input
                    type="text"
                    className="input input-full"
                    value={editCalName}
                    onChange={(e) => setEditCalName(e.target.value)}
                    autoFocus
                    required
                  />
                </label>
                <div className="field">
                  <span className="field-label">Color</span>
                  <div className="swatch-grid">
                    {EVENT_PALETTE.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        aria-label={c.name}
                        className={`swatch-btn ${editCalColor.toUpperCase() === c.hex.toUpperCase() ? "selected" : ""}`}
                        style={{ background: c.hex }}
                        onClick={() => setEditCalColor(c.hex)}
                      />
                    ))}
                  </div>
                </div>
                {confirmDeleteCal && (
                  <div className="preview-box" style={{ borderColor: "var(--danger)", color: "var(--danger)" }}>
                    Delete <strong>{editingCal.name}</strong> and all of its events permanently? Linked tasks will remain open in Vikunja, and share feeds will automatically drop this calendar.
                  </div>
                )}
              </div>
              <div className="modal-footer" style={{ justifyContent: "space-between" }}>
                {confirmDeleteCal ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      await onDeleteCalendar(editingCal.id);
                      setEditingCal(null);
                    }}
                  >
                    <Trash2 size={14} /> Confirm delete
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => setConfirmDeleteCal(true)}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn" onClick={() => setEditingCal(null)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary">
                    Save changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
}
