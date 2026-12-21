import { FormEvent, useState } from "react";
import { Calendar, Check, Repeat, Trash2, Unlink, X } from "lucide-react";
import type { CalendarEventItem, CalendarInfo, ProjectInfo, TaskItem } from "../types";
import { EVENT_PALETTE } from "../types";
import { describeRrule, toLocalDateTimeInput } from "../utils/rrule";
import { RecurrenceModal } from "./RecurrenceModal";

export type DrawerSelection =
  | { kind: "new-event"; start: string; end: string; allDay: boolean }
  | { kind: "event"; event: CalendarEventItem }
  | { kind: "task"; task: TaskItem };

interface InspectorDrawerProps {
  selection: DrawerSelection;
  calendars: CalendarInfo[];
  projects: ProjectInfo[];
  onClose: () => void;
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
  }) => Promise<void>;
  onSaveEvent: (
    event: CalendarEventItem,
    updates: {
      title: string;
      start_datetime: string;
      end_datetime: string;
      all_day: boolean;
      rrule: string | null;
      color_hex: string;
      description: string | null;
      location: string | null;
      notes_md: string | null;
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
      done: boolean;
    },
  ) => Promise<void>;
  onScheduleTaskQuick: (task: TaskItem) => Promise<void>;
  onRequestDeleteTask: (task: TaskItem) => void;
}

export function InspectorDrawer({
  selection,
  calendars,
  projects,
  onClose,
  onCreateEvent,
  onSaveEvent,
  onRequestDeleteEvent,
  onToggleLinkedTask,
  onUnlink,
  onSaveTask,
  onScheduleTaskQuick,
  onRequestDeleteTask,
}: InspectorDrawerProps) {
  if (selection.kind === "task") {
    return (
      <TaskInspector
        task={selection.task}
        projects={projects}
        onClose={onClose}
        onSave={onSaveTask}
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
  onClose,
  onCreate,
  onSave,
  onRequestDelete,
  onToggleLinkedTask,
  onUnlink,
}: {
  selection: Extract<DrawerSelection, { kind: "new-event" | "event" }>;
  calendars: CalendarInfo[];
  onClose: () => void;
  onCreate: InspectorDrawerProps["onCreateEvent"];
  onSave: InspectorDrawerProps["onSaveEvent"];
  onRequestDelete: InspectorDrawerProps["onRequestDeleteEvent"];
  onToggleLinkedTask: InspectorDrawerProps["onToggleLinkedTask"];
  onUnlink: InspectorDrawerProps["onUnlink"];
}) {
  const existing = selection.kind === "event" ? selection.event : null;
  const [title, setTitle] = useState(existing?.title || "");
  const [calendarId, setCalendarId] = useState(
    existing?.calendar_id || calendars[0]?.id || "",
  );
  const [allDay, setAllDay] = useState(
    existing ? existing.all_day : selection.kind === "new-event" ? selection.allDay : false,
  );
  const [start, setStart] = useState(
    toLocalDateTimeInput(selection.kind === "event" ? selection.event.start : selection.start),
  );
  const [end, setEnd] = useState(
    toLocalDateTimeInput(selection.kind === "event" ? selection.event.end : selection.end),
  );
  const [colorHex, setColorHex] = useState(existing?.color_hex || EVENT_PALETTE[0].hex);
  const [rrule, setRrule] = useState<string | null>(existing?.rrule || null);
  const [location, setLocation] = useState(existing?.location || "");
  const [description, setDescription] = useState(existing?.description || "");
  const [notesMd, setNotesMd] = useState(existing?.notes_md || "");
  const [showRrule, setShowRrule] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    const startIso = allDay ? start.slice(0, 10) : new Date(start).toISOString();
    const endIso = allDay ? end.slice(0, 10) : new Date(end).toISOString();

    if (existing) {
      await onSave(existing, {
        title: title.trim(),
        start_datetime: startIso,
        end_datetime: endIso,
        all_day: allDay,
        rrule,
        color_hex: colorHex,
        description: description || null,
        location: location || null,
        notes_md: notesMd || null,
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
      });
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="inspector-drawer" role="dialog" aria-label="Event inspector">
        <div className="drawer-header">
          <span className="drawer-title">{existing ? "Edit event" : "New event"}</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form className="drawer-body" id="event-inspector-form" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field-label">Title</span>
            <input
              type="text"
              className="input input-full"
              placeholder="Event title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              required
            />
          </label>

          {!existing && calendars.length > 0 && (
            <label className="field">
              <span className="field-label">Calendar</span>
              <select
                className="select-compact"
                value={calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
              >
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
            <span>All-day event</span>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">Start</span>
              <input
                type={allDay ? "date" : "datetime-local"}
                className="input tabular"
                value={allDay ? start.slice(0, 10) : start}
                onChange={(e) => setStart(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">End</span>
              <input
                type={allDay ? "date" : "datetime-local"}
                className="input tabular"
                value={allDay ? end.slice(0, 10) : end}
                onChange={(e) => setEnd(e.target.value)}
                required
              />
            </label>
          </div>

          <div className="field">
            <span className="field-label">Color</span>
            <div className="swatch-grid">
              {EVENT_PALETTE.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  aria-label={c.name}
                  title={c.name}
                  className={`swatch-btn ${colorHex.toUpperCase() === c.hex.toUpperCase() ? "selected" : ""}`}
                  style={{ background: c.hex }}
                  onClick={() => setColorHex(c.hex)}
                />
              ))}
            </div>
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
              placeholder="Synced in .ics DESCRIPTION"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          {existing && (
            <label className="field">
              <span className="field-label">Private notes</span>
              <textarea
                className="textarea"
                placeholder="Stored locally in Cadence overlay"
                value={notesMd}
                onChange={(e) => setNotesMd(e.target.value)}
              />
            </label>
          )}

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
          {existing ? (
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
              Cancel
            </button>
            <button type="submit" form="event-inspector-form" className="btn btn-primary">
              {existing ? "Save changes" : "Save event"}
            </button>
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
  onClose,
  onSave,
  onScheduleQuick,
  onUnlink,
  onRequestDelete,
}: {
  task: TaskItem;
  projects: ProjectInfo[];
  onClose: () => void;
  onSave: InspectorDrawerProps["onSaveTask"];
  onScheduleQuick: InspectorDrawerProps["onScheduleTaskQuick"];
  onUnlink: InspectorDrawerProps["onUnlink"];
  onRequestDelete: InspectorDrawerProps["onRequestDeleteTask"];
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description || "");
  const [projectId, setProjectId] = useState(task.project_id);
  const [priority, setPriority] = useState(task.priority);
  const [dueDate, setDueDate] = useState(task.due_date ? task.due_date.slice(0, 10) : "");
  const [done, setDone] = useState(task.done);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    await onSave(task, {
      title: title.trim(),
      description,
      project_id: projectId,
      priority,
      due_date: dueDate,
      done,
    });
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="inspector-drawer" role="dialog" aria-label="Task inspector">
        <div className="drawer-header">
          <span className="drawer-title">Edit task</span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form className="drawer-body" id="task-inspector-form" onSubmit={handleSubmit}>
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
                    {le.start && <div className="task-meta tabular">{le.start.slice(0, 16).replace("T", " ")}</div>}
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
