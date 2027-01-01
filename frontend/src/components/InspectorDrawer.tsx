import { FormEvent, useState } from "react";
import { Bell, Calendar, Check, Plus, Repeat, Star, Trash2, Unlink, X } from "lucide-react";
import { api } from "../api/client";
import type {
  CalendarEventItem,
  CalendarInfo,
  LabelItem,
  ProjectInfo,
  TaskItem,
  TaskReminder,
} from "../types";
import {
  ESTIMATE_PRESETS,
  EVENT_PALETTE,
  EVENT_REMINDER_PRESETS,
  TASK_REMINDER_PRESETS,
} from "../types";
import { describeRrule, TASK_REPEAT_PRESETS, toLocalDateTimeInput } from "../utils/rrule";
import { ColorSwatchRow } from "./ColorSwatchRow";
import { RecurrenceModal } from "./RecurrenceModal";

function shiftYmd(ymd: string, deltaDays: number): string {
  const m = ymd.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd.slice(0, 10);
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

export type DrawerSelection =
  | { kind: "new-event"; start: string; end: string; allDay: boolean }
  | { kind: "event"; event: CalendarEventItem }
  | { kind: "task"; task: TaskItem };

interface InspectorDrawerProps {
  selection: DrawerSelection;
  calendars: CalendarInfo[];
  projects: ProjectInfo[];
  labels: LabelItem[];
  defaultCalendarId?: string;
  onClose: () => void;
  onRefreshTasks: () => Promise<void>;
  onCreateEvent: (payload: {
    title: string;
    start_datetime: string;
    end_datetime: string;
    calendar_id: string | null;
    all_day: boolean;
    rrule: string | null;
    color_hex: string;
    description: string | null;
    location: string | null;
    notes_md?: string | null;
    reminder_minutes: number[];
  }) => Promise<void>;
  onSaveEvent: (
    event: CalendarEventItem,
    updates: {
      title: string;
      start_datetime: string;
      end_datetime: string;
      target_calendar_id?: string | null;
      all_day: boolean;
      rrule: string | null;
      color_hex: string;
      description: string | null;
      location: string | null;
      notes_md: string | null;
      reminder_minutes: number[];
    },
  ) => Promise<void>;
  onRequestDeleteEvent: (event: CalendarEventItem) => void;
  onToggleLinkedTask: (taskId: number, done: boolean) => Promise<void>;
  onUnlink: (linkId: number) => Promise<void>;
  onSaveTask: (
    task: TaskItem,
    updates: {
      title: string;
      description: string;
      project_id: number;
      priority: number;
      due_date: string;
      hex_color: string;
      done: boolean;
      is_favorite: boolean;
      repeat_after: number;
      repeat_mode: number;
      estimate_minutes: number;
      reminders: TaskReminder[];
      cascade_subtasks_project?: boolean;
    },
  ) => Promise<void>;
  onSelectTaskById?: (taskId: number) => void;
  onSetTaskParent?: (task: TaskItem, parentTaskId: number | null) => Promise<void>;
  onScheduleTaskQuick: (task: TaskItem) => Promise<void>;
  onRequestDeleteTask: (task: TaskItem) => void;
}

export function InspectorDrawer({
  selection,
  calendars,
  projects,
  labels,
  defaultCalendarId,
  onClose,
  onRefreshTasks,
  onCreateEvent,
  onSaveEvent,
  onRequestDeleteEvent,
  onToggleLinkedTask,
  onUnlink,
  onSaveTask,
  onSelectTaskById,
  onSetTaskParent,
  onScheduleTaskQuick,
  onRequestDeleteTask,
}: InspectorDrawerProps) {
  if (selection.kind === "task") {
    return (
      <TaskInspector
        task={selection.task}
        projects={projects}
        labels={labels}
        onClose={onClose}
        onRefreshTasks={onRefreshTasks}
        onSave={onSaveTask}
        onSelectTaskById={onSelectTaskById}
        onSetTaskParent={onSetTaskParent}
        onScheduleQuick={onScheduleTaskQuick}
        onUnlink={onUnlink}
        onRequestDelete={onRequestDeleteTask}
      />
    );
  }
  return (
    <EventInspector
      selection={selection}
      calendars={calendars}
      defaultCalendarId={defaultCalendarId}
      onClose={onClose}
      onCreate={onCreateEvent}
      onSave={onSaveEvent}
      onRequestDelete={onRequestDeleteEvent}
      onToggleLinkedTask={onToggleLinkedTask}
      onUnlink={onUnlink}
    />
  );
}

function EventInspector({
  selection,
  calendars,
  defaultCalendarId,
  onClose,
  onCreate,
  onSave,
  onRequestDelete,
  onToggleLinkedTask,
  onUnlink,
}: {
  selection: Extract<DrawerSelection, { kind: "new-event" | "event" }>;
  calendars: CalendarInfo[];
  defaultCalendarId?: string;
  onClose: () => void;
  onCreate: InspectorDrawerProps["onCreateEvent"];
  onSave: InspectorDrawerProps["onSaveEvent"];
  onRequestDelete: InspectorDrawerProps["onRequestDeleteEvent"];
  onToggleLinkedTask: InspectorDrawerProps["onToggleLinkedTask"];
  onUnlink: InspectorDrawerProps["onUnlink"];
}) {
  const existing = selection.kind === "event" ? selection.event : null;
  const sourceCalendar = existing
    ? calendars.find((c) => c.id === existing.calendar_id)
    : undefined;
  const isReadOnlyEvent = Boolean(sourceCalendar?.read_only);
  const writableCalendars = calendars.filter((c) => !c.read_only);
  const [title, setTitle] = useState(existing?.title || "");
  const preferredCal =
    defaultCalendarId && writableCalendars.some((c) => c.id === defaultCalendarId)
      ? defaultCalendarId
      : writableCalendars[0]?.id || calendars[0]?.id || "";
  const [calendarId, setCalendarId] = useState(existing?.calendar_id || preferredCal);
  const initAllDay = existing
    ? existing.all_day
    : selection.kind === "new-event"
      ? selection.allDay
      : false;
  const [allDay, setAllDay] = useState(initAllDay);
  const [start, setStart] = useState(
    toLocalDateTimeInput(selection.kind === "event" ? selection.event.start : selection.start),
  );
  // RFC 5545 DTEND is exclusive for all-day events; convert to inclusive UI date on load.
  const [end, setEnd] = useState(() => {
    const rawStart = selection.kind === "event" ? selection.event.start : selection.start;
    const rawEnd = selection.kind === "event" ? selection.event.end : selection.end;
    if (initAllDay) {
      const sYmd = rawStart.slice(0, 10);
      const eYmd = rawEnd.slice(0, 10);
      const inclusive = eYmd && eYmd > sYmd ? shiftYmd(eYmd, -1) : sYmd;
      return `${inclusive}T10:00`;
    }
    return toLocalDateTimeInput(rawEnd);
  });
  const [colorHex, setColorHex] = useState(existing?.color_hex || EVENT_PALETTE[0].hex);
  const [rrule, setRrule] = useState<string | null>(existing?.rrule || null);
  const [location, setLocation] = useState(existing?.location || "");
  const [description, setDescription] = useState(existing?.description || "");
  const [notesMd, setNotesMd] = useState(existing?.notes_md || "");
  const [reminderMinutes, setReminderMinutes] = useState<number[]>(
    existing?.reminder_minutes ? [...existing.reminder_minutes].sort((a, b) => a - b) : [],
  );
  const [showRrule, setShowRrule] = useState(false);

  function addEventReminder(mins: number) {
    setReminderMinutes((prev) =>
      prev.includes(mins) ? prev : [...prev, mins].sort((a, b) => a - b),
    );
  }

  function removeEventReminder(mins: number) {
    setReminderMinutes((prev) => prev.filter((m) => m !== mins));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isReadOnlyEvent || !title.trim()) return;
    let startIso: string;
    let endIso: string;
    if (allDay) {
      startIso = start.slice(0, 10);
      const inclusiveEnd = end.slice(0, 10) >= startIso ? end.slice(0, 10) : startIso;
      // Convert inclusive UI end date back to RFC 5545 exclusive DTEND
      endIso = shiftYmd(inclusiveEnd, 1);
      if (!startIso || !endIso) return;
    } else {
      const sd = new Date(start);
      const ed = new Date(end);
      if (Number.isNaN(sd.getTime()) || Number.isNaN(ed.getTime())) return;
      startIso = sd.toISOString();
      endIso = ed.toISOString();
    }

    if (existing) {
      await onSave(existing, {
        title: title.trim(),
        start_datetime: startIso,
        end_datetime: endIso,
        target_calendar_id:
          calendarId && calendarId !== existing.calendar_id ? calendarId : undefined,
        all_day: allDay,
        rrule,
        color_hex: colorHex,
        description: description || null,
        location: location || null,
        notes_md: notesMd || null,
        reminder_minutes: reminderMinutes,
      });
    } else {
      await onCreate({
        title: title.trim(),
        start_datetime: startIso,
        end_datetime: endIso,
        calendar_id: calendarId || null,
        all_day: allDay,
        rrule,
        color_hex: colorHex,
        description: description || null,
        location: location || null,
        notes_md: notesMd || null,
        reminder_minutes: reminderMinutes,
      });
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="inspector-drawer" role="dialog" aria-label="Event inspector">
        <div className="drawer-header">
          <span className="drawer-title">
            {existing ? (isReadOnlyEvent ? "Event details" : "Edit event") : "New event"}
          </span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form className="drawer-body" id="event-inspector-form" onSubmit={handleSubmit}>
          {isReadOnlyEvent && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                fontSize: 12,
                color: "var(--text-muted)",
              }}
            >
              Read-only event from subscribed calendar{" "}
              <strong>{sourceCalendar?.name}</strong>. Manage this feed under Subscriptions &amp;
              Import.
            </div>
          )}
          <label className="field">
            <span className="field-label">Title</span>
            <input
              type="text"
              className="input input-full"
              placeholder="Event title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              readOnly={isReadOnlyEvent}
              autoFocus={!isReadOnlyEvent}
              required
            />
          </label>

          {!isReadOnlyEvent && writableCalendars.length > 0 && (
            <label className="field">
              <span className="field-label">Calendar</span>
              <select
                className="select-compact"
                value={calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
              >
                {writableCalendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={allDay}
              onChange={(e) => {
                const nextAllDay = e.target.checked;
                setAllDay(nextAllDay);
                if (!nextAllDay) {
                  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) setStart(`${start}T09:00`);
                  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) setEnd(`${end}T10:00`);
                }
              }}
            />
            <span>All-day event</span>
          </label>

          <div className="field-row field-row-stack">
            <label className="field">
              <span className="field-label">Start</span>
              <input
                type={allDay ? "date" : "datetime-local"}
                className="input input-full tabular"
                value={allDay ? start.slice(0, 10) : start}
                onChange={(e) => setStart(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">End{allDay ? " (inclusive)" : ""}</span>
              <input
                type={allDay ? "date" : "datetime-local"}
                className="input input-full tabular"
                value={allDay ? end.slice(0, 10) : end}
                onChange={(e) => setEnd(e.target.value)}
                required
              />
            </label>
          </div>

          <div className="field">
            <span className="field-label">Color</span>
            <ColorSwatchRow selectedHex={colorHex} onSelect={setColorHex} size={24} />
          </div>

          <div className="field">
            <span className="field-label">Repeat</span>
            <button
              type="button"
              className="btn"
              style={{ justifyContent: "space-between" }}
              onClick={() => setShowRrule(true)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Repeat size={14} />
                {describeRrule(rrule)}
              </span>
              <span style={{ color: "var(--text-muted)", fontSize: 12 }}>Edit</span>
            </button>
          </div>

          <div className="field">
            <span className="field-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Bell size={12} /> Reminders
            </span>
            {reminderMinutes.length > 0 && (
              <div className="reminder-chips">
                {reminderMinutes.map((m) => {
                  const preset = EVENT_REMINDER_PRESETS.find((p) => p.minutes === m);
                  const label = preset
                    ? preset.label
                    : m === 0
                      ? "At start"
                      : m % 1440 === 0
                        ? `${m / 1440} day${m === 1440 ? "" : "s"} before`
                        : m % 60 === 0
                          ? `${m / 60} hr before`
                          : `${m} min before`;
                  return (
                    <span key={m} className="reminder-chip tabular">
                      <span>{label}</span>
                      {!isReadOnlyEvent && (
                        <button
                          type="button"
                          className="reminder-chip-remove"
                          aria-label={`Remove reminder ${label}`}
                          onClick={() => removeEventReminder(m)}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
            {!isReadOnlyEvent && (
              <>
                <select
                  className="select-compact"
                  value=""
                  aria-label="Add event reminder"
                  onChange={(e) => {
                    if (e.target.value !== "") addEventReminder(Number(e.target.value));
                  }}
                >
                  <option value="">+ Add reminder...</option>
                  {EVENT_REMINDER_PRESETS.filter((p) => !reminderMinutes.includes(p.minutes)).map(
                    (p) => (
                      <option key={p.minutes} value={String(p.minutes)}>
                        {p.label}
                      </option>
                    ),
                  )}
                </select>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Alerts trigger in open browser tabs (enable in Settings) or natively in Desktop/iOS.
                </span>
              </>
            )}
          </div>

          <label className="field">
            <span className="field-label">Location</span>
            <input
              type="text"
              className="input input-full"
              placeholder="Optional location"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Description</span>
            <textarea
              className="textarea"
              placeholder="Description..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Private notes</span>
            <textarea
              className="textarea"
              placeholder="Private notes (overlay only, not synced to CalDAV)..."
              value={notesMd}
              onChange={(e) => setNotesMd(e.target.value)}
            />
          </label>

          {existing && existing.linked_tasks.length > 0 && (
            <div className="field">
              <span className="field-label">
                Linked tasks ({existing.linked_done_count}/{existing.linked_total_count})
              </span>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {existing.linked_tasks.map((lt) => (
                  <div
                    key={lt.link_id}
                    className="task-card"
                    style={{ cursor: "default", alignItems: "center" }}
                  >
                    <button
                      type="button"
                      className={`task-check ${lt.done ? "checked" : ""}`}
                      onClick={() => void onToggleLinkedTask(lt.task_id, !lt.done)}
                      aria-label={`Toggle ${lt.title}`}
                    >
                      {lt.done && <Check size={11} strokeWidth={3} />}
                    </button>
                    <span className="task-title" style={{ flex: 1 }}>
                      {lt.title}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      style={{ width: 24, height: 24 }}
                      onClick={() => void onUnlink(lt.link_id)}
                      aria-label="Unlink task"
                      title="Unlink task"
                    >
                      <Unlink size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>

        <div className="drawer-footer">
          {existing && !isReadOnlyEvent ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => onRequestDelete(existing)}
            >
              <Trash2 size={14} />
              Delete
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              {isReadOnlyEvent ? "Close" : "Cancel"}
            </button>
            {!isReadOnlyEvent && (
              <button type="submit" form="event-inspector-form" className="btn btn-primary">
                {existing ? "Save changes" : "Save event"}
              </button>
            )}
          </div>
        </div>
      </aside>

      {showRrule && (
        <RecurrenceModal
          initialRrule={rrule}
          onSave={setRrule}
          onClose={() => setShowRrule(false)}
        />
      )}
    </>
  );
}

function TaskInspector({
  task,
  projects,
  labels,
  onClose,
  onRefreshTasks,
  onSave,
  onSelectTaskById,
  onSetTaskParent,
  onScheduleQuick,
  onUnlink,
  onRequestDelete,
}: {
  task: TaskItem;
  projects: ProjectInfo[];
  labels: LabelItem[];
  onClose: () => void;
  onRefreshTasks: () => Promise<void>;
  onSave: InspectorDrawerProps["onSaveTask"];
  onSelectTaskById?: (taskId: number) => void;
  onSetTaskParent?: (task: TaskItem, parentTaskId: number | null) => Promise<void>;
  onScheduleQuick: InspectorDrawerProps["onScheduleTaskQuick"];
  onUnlink: InspectorDrawerProps["onUnlink"];
  onRequestDelete: InspectorDrawerProps["onRequestDeleteTask"];
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description || "");
  const [projectId, setProjectId] = useState(task.project_id);
  const [priority, setPriority] = useState(task.priority);
  const [dueDate, setDueDate] = useState(task.due_date ? task.due_date.slice(0, 10) : "");
  const [hexColor, setHexColor] = useState(task.hex_color || "");
  const [done, setDone] = useState(task.done);
  const [isFavorite, setIsFavorite] = useState(task.is_favorite);
  const [estimateMinutes, setEstimateMinutes] = useState(task.estimate_minutes || 0);
  const [repeatKey, setRepeatKey] = useState(() => {
    const idx = TASK_REPEAT_PRESETS.findIndex(
      (p) => p.mode === task.repeat_mode && p.seconds === task.repeat_after,
    );
    return idx >= 0 ? String(idx) : "0";
  });
  const [subtasks, setSubtasks] = useState(task.subtasks);
  const [newSubtask, setNewSubtask] = useState("");
  const [cascadeSubtasks, setCascadeSubtasks] = useState(true);
  const [reminders, setReminders] = useState<TaskReminder[]>(task.reminders || []);
  const [customReminderAt, setCustomReminderAt] = useState("");
  const [attachedLabelIds, setAttachedLabelIds] = useState<number[]>(
    task.label_items.map((l) => l.id),
  );

  function addRelativeReminder(seconds: number) {
    setReminders((prev) => {
      if (prev.some((r) => r.relative_to === "due_date" && r.relative_period === seconds)) {
        return prev;
      }
      return [...prev, { relative_period: seconds, relative_to: "due_date" }];
    });
  }

  function addAbsoluteReminder() {
    if (!customReminderAt) return;
    const dt = new Date(customReminderAt);
    if (Number.isNaN(dt.getTime())) return;
    const iso = dt.toISOString();
    setReminders((prev) =>
      prev.some((r) => !r.relative_to && r.reminder === iso)
        ? prev
        : [...prev, { reminder: iso, relative_period: 0, relative_to: null }],
    );
    setCustomReminderAt("");
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    const preset = TASK_REPEAT_PRESETS[Number(repeatKey)] || TASK_REPEAT_PRESETS[0];
    await onSave(task, {
      title: title.trim(),
      description,
      project_id: projectId,
      priority,
      due_date: dueDate,
      hex_color: hexColor,
      done,
      is_favorite: isFavorite,
      repeat_after: preset.seconds,
      repeat_mode: preset.mode,
      estimate_minutes: estimateMinutes,
      reminders,
      cascade_subtasks_project: projectId !== task.project_id && subtasks.length > 0 && cascadeSubtasks,
    });
  }

  const [subtaskError, setSubtaskError] = useState<string | null>(null);

  async function handleToggleLabel(labelId: number) {
    setSubtaskError(null);
    const has = attachedLabelIds.includes(labelId);
    try {
      if (has) {
        await api.detachLabel(task.id, labelId);
        setAttachedLabelIds((prev) => prev.filter((id) => id !== labelId));
      } else {
        await api.attachLabel(task.id, labelId);
        setAttachedLabelIds((prev) => [...prev, labelId]);
      }
      await onRefreshTasks();
    } catch (err) {
      setSubtaskError(err instanceof Error ? err.message : "Failed to update label");
    }
  }

  async function handleAddSubtask() {
    const text = newSubtask.trim();
    if (!text) return;
    setSubtaskError(null);
    try {
      const created = await api.createSubtask(task.id, text, {
        project_id: projectId,
        hex_color: hexColor || undefined,
        due_date: dueDate || undefined,
      });
      setNewSubtask("");
      setSubtasks((prev) => [...prev, created]);
      await onRefreshTasks();
    } catch (err) {
      setSubtaskError(err instanceof Error ? err.message : "Failed to add subtask");
    }
  }

  async function handleToggleSubtask(stId: number, currentDone: boolean) {
    setSubtaskError(null);
    try {
      await api.completeTask(stId, !currentDone);
      setSubtasks((prev) =>
        prev.map((s) => (s.id === stId ? { ...s, done: !currentDone } : s)),
      );
      await onRefreshTasks();
    } catch (err) {
      setSubtaskError(err instanceof Error ? err.message : "Failed to update subtask");
    }
  }

  async function handleDeleteSubtask(stId: number) {
    setSubtaskError(null);
    try {
      await api.deleteTask(stId, false);
      setSubtasks((prev) => prev.filter((s) => s.id !== stId));
      await onRefreshTasks();
    } catch (err) {
      setSubtaskError(err instanceof Error ? err.message : "Failed to delete subtask");
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="inspector-drawer" role="dialog" aria-label="Task inspector">
        <div className="drawer-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="drawer-title">Edit task</span>
            <button
              type="button"
              className={`star-btn ${isFavorite ? "active" : ""}`}
              onClick={() => setIsFavorite((v) => !v)}
              aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
            >
              <Star size={15} fill={isFavorite ? "currentColor" : "none"} />
            </button>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form className="drawer-body" id="task-inspector-form" onSubmit={handleSubmit}>
          {task.parent_task_id && (
            <div className="parent-task-pill-row">
              <button
                type="button"
                className="parent-task-pill"
                onClick={() => task.parent_task_id && onSelectTaskById?.(task.parent_task_id)}
              >
                Subtask of: <strong>{task.parent_task_title || `#${task.parent_task_id}`}</strong>
              </button>
              {onSetTaskParent && (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  style={{ width: 24, height: 24 }}
                  aria-label="Remove parent task"
                  title="Make top-level task"
                  onClick={() => void onSetTaskParent(task, null)}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}

          <label className="field">
            <span className="field-label">Title</span>
            <input
              type="text"
              className="input input-full"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} />
            <span>Completed</span>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Project</span>
              <select
                className="select-compact"
                value={String(projectId)}
                onChange={(e) => setProjectId(Number(e.target.value))}
              >
                {projects.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Priority</span>
              <select
                className="select-compact"
                value={String(priority)}
                onChange={(e) => setPriority(Number(e.target.value))}
              >
                <option value="0">None</option>
                <option value="1">Low</option>
                <option value="2">Medium</option>
                <option value="3">High</option>
                <option value="4">Urgent</option>
              </select>
            </label>
          </div>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Due date</span>
              <input
                type="date"
                className="input tabular"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Time estimate</span>
              <select
                className="select-compact"
                value={String(estimateMinutes)}
                onChange={(e) => setEstimateMinutes(Number(e.target.value))}
              >
                {ESTIMATE_PRESETS.map((p) => (
                  <option key={p.minutes} value={String(p.minutes)}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="field">
            <span className="field-label">Color</span>
            <ColorSwatchRow
              selectedHex={hexColor}
              onSelect={setHexColor}
              onClear={hexColor ? () => setHexColor("") : undefined}
              size={24}
            />
          </div>

          {projectId !== task.project_id && subtasks.length > 0 && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-muted)" }}>
              <input
                type="checkbox"
                checked={cascadeSubtasks}
                onChange={(e) => setCascadeSubtasks(e.target.checked)}
              />
              <span>Also move {subtasks.length} subtask{subtasks.length === 1 ? "" : "s"} to this project</span>
            </label>
          )}

          <label className="field">
            <span className="field-label">Repeat</span>
            <select
              className="select-compact"
              value={repeatKey}
              onChange={(e) => setRepeatKey(e.target.value)}
            >
              {TASK_REPEAT_PRESETS.map((p, idx) => (
                <option key={p.label} value={String(idx)}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <div className="field">
            <span className="field-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Bell size={12} /> Reminders
            </span>
            {reminders.length > 0 && (
              <div className="reminder-chips">
                {reminders.map((rem, idx) => {
                  const preset = rem.relative_to
                    ? TASK_REMINDER_PRESETS.find((p) => p.seconds === rem.relative_period)
                    : undefined;
                  const label = rem.relative_to
                    ? preset
                      ? preset.label
                      : `${Math.round(Math.abs(rem.relative_period) / 60)} min before due`
                    : rem.reminder
                      ? toLocalDateTimeInput(rem.reminder).replace("T", " ")
                      : "Reminder";
                  return (
                    <span key={`${rem.relative_to || "abs"}-${rem.relative_period}-${rem.reminder || idx}`} className="reminder-chip tabular">
                      <span>{label}</span>
                      <button
                        type="button"
                        className="reminder-chip-remove"
                        aria-label={`Remove reminder ${label}`}
                        onClick={() => setReminders((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            <div className="reminder-add-row">
              <select
                className="select-compact"
                style={{ flex: 1 }}
                value=""
                aria-label="Add relative task reminder"
                onChange={(e) => {
                  if (e.target.value !== "") addRelativeReminder(Number(e.target.value));
                }}
              >
                <option value="">+ Relative to due...</option>
                {TASK_REMINDER_PRESETS.map((p) => (
                  <option key={p.seconds} value={String(p.seconds)}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="reminder-add-row">
              <input
                type="datetime-local"
                className="input tabular"
                style={{ flex: 1, minWidth: 0 }}
                aria-label="Custom reminder date and time"
                value={customReminderAt}
                onChange={(e) => setCustomReminderAt(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-icon"
                onClick={addAbsoluteReminder}
                disabled={!customReminderAt}
                aria-label="Add custom reminder"
              >
                <Plus size={14} />
              </button>
            </div>
            {!dueDate && reminders.some((r) => r.relative_to === "due_date") && (
              <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                Set a due date for relative reminders to trigger.
              </span>
            )}
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
              Alerts trigger in open browser tabs (enable in Settings) or natively in Desktop/iOS.
            </span>
          </div>

          {labels.length > 0 && (
            <div className="field">
              <span className="field-label">Labels</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {labels.map((lbl) => {
                  const active = attachedLabelIds.includes(lbl.id);
                  const color = lbl.hex_color || "#5B8DEF";
                  return (
                    <button
                      key={lbl.id}
                      type="button"
                      className={`chip-btn ${active ? "active" : ""}`}
                      style={
                        active
                          ? { background: color, borderColor: color, color: "#fff" }
                          : { borderColor: color, color }
                      }
                      onClick={() => void handleToggleLabel(lbl.id)}
                    >
                      {lbl.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="field">
            <span className="field-label">
              Subtasks ({subtasks.filter((s) => s.done).length}/{subtasks.length})
            </span>
            {subtaskError && (
              <div style={{ fontSize: 12, color: "var(--danger)" }}>{subtaskError}</div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {subtasks.map((st) => (
                <div key={st.id} className="subtask-row">
                  <button
                    type="button"
                    className={`task-check ${st.done ? "checked" : ""}`}
                    onClick={() => void handleToggleSubtask(st.id, st.done)}
                    aria-label={`Toggle ${st.title}`}
                  >
                    {st.done && <Check size={10} strokeWidth={3} />}
                  </button>
                  <span
                    style={{
                      flex: 1,
                      fontSize: 13,
                      textDecoration: st.done ? "line-through" : "none",
                      opacity: st.done ? 0.6 : 1,
                    }}
                  >
                    {st.title}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 22, height: 22 }}
                    onClick={() => void handleDeleteSubtask(st.id)}
                    aria-label={`Delete ${st.title}`}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              <div style={{ display: "flex", gap: 6, marginTop: 2 }}>
                <input
                  type="text"
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="Add subtask..."
                  value={newSubtask}
                  onChange={(e) => setNewSubtask(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddSubtask();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => void handleAddSubtask()}
                  aria-label="Add subtask"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          </div>

          <label className="field">
            <span className="field-label">Notes</span>
            <textarea
              className="textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <button type="button" className="btn" onClick={() => void onScheduleQuick(task)}>
            <Calendar size={14} />
            Schedule task on calendar
          </button>

          {task.linked_events.length > 0 && (
            <div className="field">
              <span className="field-label">Linked events ({task.linked_events.length})</span>
              {task.linked_events.map((le) => (
                <div key={le.link_id} className="task-card" style={{ cursor: "default", alignItems: "center" }}>
                  <div className="task-body">
                    <div className="task-title">{le.title || le.event_uid}</div>
                    {le.start && (
                      <div className="task-meta tabular">{le.start.slice(0, 16).replace("T", " ")}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 24, height: 24 }}
                    onClick={() => void onUnlink(le.link_id)}
                    aria-label="Unlink event"
                  >
                    <Unlink size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </form>

        <div className="drawer-footer">
          <button type="button" className="btn btn-danger" onClick={() => onRequestDelete(task)}>
            <Trash2 size={14} />
            Delete
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form="task-inspector-form" className="btn btn-primary">
              Save task
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
