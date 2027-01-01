import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CheckSquare, Clock, MapPin, Star, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { CalendarInfo, LabelItem, ProjectInfo } from "../types";
import { EVENT_PALETTE, PRIORITY_LABELS } from "../types";
import { parseQuickAdd } from "../utils/nlpQuickAdd";
import { toLocalDateTimeInput } from "../utils/rrule";

export type QuickAddKind = "task" | "event";

interface QuickAddSheetProps {
  open: boolean;
  initialKind: QuickAddKind;
  calendars: CalendarInfo[];
  projects: ProjectInfo[];
  labels?: LabelItem[];
  defaultCalendarId?: string;
  defaultProjectId?: number | null;
  defaultEventDuration?: number;
  onClose: () => void;
  onCreateTask: (payload: {
    title: string;
    project_id: number | null;
    due_date: string | null;
    priority: number;
    is_favorite: boolean;
    estimate_minutes: number | null;
    label_ids?: number[];
  }) => Promise<void>;
  onCreateEvent: (payload: {
    title: string;
    start_datetime: string;
    end_datetime: string;
    calendar_id: string | null;
    all_day: boolean;
    color_hex: string;
    location: string | null;
  }) => Promise<void>;
}

function formatDateYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getDefaultEventBounds(durationMinutes: number): { start: string; end: string } {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  return {
    start: toLocalDateTimeInput(start.toISOString()),
    end: toLocalDateTimeInput(end.toISOString()),
  };
}

export function QuickAddSheet({
  open,
  initialKind,
  calendars,
  projects,
  labels = [],
  defaultCalendarId,
  defaultProjectId,
  defaultEventDuration = 60,
  onClose,
  onCreateTask,
  onCreateEvent,
}: QuickAddSheetProps) {
  const [kind, setKind] = useState<QuickAddKind>(initialKind);
  const [submitting, setSubmitting] = useState(false);

  // Task state
  const [taskTitle, setTaskTitle] = useState("");
  const [projectId, setProjectId] = useState<number | "">("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState(0);
  const [isFavorite, setIsFavorite] = useState(false);
  const [estimate, setEstimate] = useState<number>(0);

  // Event state
  const [eventTitle, setEventTitle] = useState("");
  const [calendarId, setCalendarId] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [colorHex, setColorHex] = useState<string>(EVENT_PALETTE[0].hex);
  const [location, setLocation] = useState("");

  const titleInputRef = useRef<HTMLInputElement>(null);
  const dragStartY = useRef<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [nlpDismissed, setNlpDismissed] = useState(false);

  const writableCalendars = useMemo(
    () => calendars.filter((c) => !c.read_only),
    [calendars],
  );

  const parsedNlp = useMemo(() => {
    const raw = kind === "task" ? taskTitle : eventTitle;
    if (!raw.trim() || nlpDismissed) return null;
    const res = parseQuickAdd(
      raw,
      kind,
      projects,
      writableCalendars,
      defaultEventDuration,
      new Date(),
      labels,
    );
    return res.chips.length > 0 && res.cleanTitle.length > 0 ? res : null;
  }, [kind, taskTitle, eventTitle, nlpDismissed, projects, writableCalendars, defaultEventDuration, labels]);

  const todayYmd = useMemo(() => formatDateYmd(new Date()), []);
  const tomorrowYmd = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return formatDateYmd(d);
  }, []);
  const nextWeekYmd = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return formatDateYmd(d);
  }, []);

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setDragOffsetY(0);
    setNlpDismissed(false);
    setTaskTitle("");
    setDueDate("");
    setPriority(0);
    setIsFavorite(false);
    setEstimate(0);
    const inbox = projects.find((p) => p.title.toLowerCase() === "inbox") || projects[0];
    setProjectId(defaultProjectId ?? inbox?.id ?? "");

    const bounds = getDefaultEventBounds(defaultEventDuration);
    setEventTitle("");
    setAllDay(false);
    setStart(bounds.start);
    setEnd(bounds.end);
    setLocation("");
    setColorHex(EVENT_PALETTE[0].hex);
    setCalendarId(
      (defaultCalendarId && writableCalendars.some((c) => c.id === defaultCalendarId)
        ? defaultCalendarId
        : writableCalendars[0]?.id) || "",
    );

    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 120);
    return () => window.clearTimeout(timer);
  }, [open, initialKind, projects, writableCalendars, defaultCalendarId, defaultProjectId, defaultEventDuration]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      if (kind === "task") {
        const trimmed = (parsedNlp?.cleanTitle || taskTitle).trim();
        if (!trimmed) return;
        const resolvedDue = dueDate || parsedNlp?.dueDate || null;
        const resolvedPriority = priority || parsedNlp?.priority || 0;
        const resolvedFav = isFavorite || Boolean(parsedNlp?.isFavorite);
        const resolvedEstimate = estimate > 0 ? estimate : parsedNlp?.durationMinutes ?? null;
        const resolvedProjectId =
          parsedNlp?.projectId ?? (projectId === "" ? null : Number(projectId));
        await onCreateTask({
          title: trimmed,
          project_id: resolvedProjectId,
          due_date: resolvedDue,
          priority: resolvedPriority,
          is_favorite: resolvedFav,
          estimate_minutes: resolvedEstimate,
          label_ids: parsedNlp?.labelIds,
        });
      } else {
        const trimmed = (parsedNlp?.cleanTitle || eventTitle).trim();
        if (!trimmed) return;
        const effectiveStart = parsedNlp?.startLocal || start;
        const effectiveEnd = parsedNlp?.endLocal || end;
        const startIso = allDay ? effectiveStart.slice(0, 10) : new Date(effectiveStart).toISOString();
        const endIso = allDay ? effectiveEnd.slice(0, 10) : new Date(effectiveEnd).toISOString();
        await onCreateEvent({
          title: trimmed,
          start_datetime: startIso,
          end_datetime: endIso,
          calendar_id: parsedNlp?.calendarId || calendarId || null,
          all_day: allDay,
          color_hex: colorHex,
          location: location.trim() || null,
        });
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="quick-add-backdrop"
          className="modal-backdrop quick-add-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
        >
          <motion.div
            key="quick-add-sheet"
            className="modal quick-add-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={kind === "task" ? "Quick add task" : "Quick add event"}
            initial={{ y: "100%" }}
            animate={{ y: dragOffsetY }}
            exit={{ y: "100%" }}
            transition={
              dragStartY.current !== null
                ? { duration: 0 }
                : { type: "spring", stiffness: 420, damping: 38 }
            }
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="sheet-grab-area"
              onTouchStart={(e) => {
                dragStartY.current = e.touches[0].clientY;
              }}
              onTouchMove={(e) => {
                if (dragStartY.current === null) return;
                const dy = Math.max(0, e.touches[0].clientY - dragStartY.current);
                setDragOffsetY(dy);
              }}
              onTouchEnd={() => {
                if (dragOffsetY > 90) {
                  dragStartY.current = null;
                  onClose();
                } else {
                  dragStartY.current = null;
                  setDragOffsetY(0);
                }
              }}
            >
              <span className="sheet-grab-handle" aria-hidden="true" />
            </div>

            <div className="quick-add-header">
              <div className="segmented quick-add-toggle" role="tablist" aria-label="Item type">
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "task"}
                  className={kind === "task" ? "active" : ""}
                  onClick={() => {
                    setKind("task");
                    setTimeout(() => titleInputRef.current?.focus(), 40);
                  }}
                >
                  <CheckSquare size={14} /> Task
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "event"}
                  className={kind === "event" ? "active" : ""}
                  onClick={() => {
                    setKind("event");
                    setTimeout(() => titleInputRef.current?.focus(), 40);
                  }}
                >
                  <CalendarDays size={14} /> Event
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={onClose}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <form className="modal-body quick-add-body" onSubmit={handleSubmit}>
              {kind === "task" ? (
                <>
                  <input
                    ref={titleInputRef}
                    type="text"
                    className="input input-full quick-add-title-input"
                    placeholder="Add task (e.g. tomorrow !high @tag)"
                    value={taskTitle}
                    onChange={(e) => {
                      setTaskTitle(e.target.value);
                      setNlpDismissed(false);
                    }}
                    required
                  />
                  {parsedNlp && (
                    <div className="quick-chip-row" aria-label="Detected fields">
                      {parsedNlp.chips.map((chip) => (
                        <span
                          key={`${chip.key}-${chip.label}`}
                          className="quick-chip active"
                          style={{ cursor: "default", fontSize: 11.5 }}
                        >
                          {chip.label}
                        </span>
                      ))}
                      <button
                        type="button"
                        className="quick-chip"
                        style={{ fontSize: 11.5 }}
                        onClick={() => setNlpDismissed(true)}
                      >
                        Keep literal
                      </button>
                    </div>
                  )}

                  <div className="quick-chip-row" aria-label="Quick due date">
                    {[
                      ["Today", todayYmd],
                      ["Tomorrow", tomorrowYmd],
                      ["Next week", nextWeekYmd],
                    ].map(([label, ymd]) => (
                      <button
                        key={label}
                        type="button"
                        className={`quick-chip ${dueDate === ymd ? "active" : ""}`}
                        onClick={() => setDueDate(dueDate === ymd ? "" : ymd)}
                      >
                        {label}
                      </button>
                    ))}
                    <label className={`quick-chip quick-chip-date ${dueDate && dueDate !== todayYmd && dueDate !== tomorrowYmd && dueDate !== nextWeekYmd ? "active" : ""}`}>
                      <span>{dueDate || "Date"}</span>
                      <input
                        type="date"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        aria-label="Pick due date"
                      />
                    </label>
                  </div>

                  <div className="quick-chip-row" aria-label="Priority">
                    {[0, 1, 2, 3, 4].map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={`quick-chip ${priority === p ? "active" : ""}`}
                        style={
                          priority === p && p > 0
                            ? { borderColor: PRIORITY_LABELS[p].color, color: PRIORITY_LABELS[p].color }
                            : undefined
                        }
                        onClick={() => setPriority(p)}
                      >
                        {PRIORITY_LABELS[p].label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`quick-chip ${isFavorite ? "active fav" : ""}`}
                      onClick={() => setIsFavorite((v) => !v)}
                      aria-label="Toggle favorite"
                    >
                      <Star size={13} fill={isFavorite ? "currentColor" : "none"} /> Star
                    </button>
                  </div>

                  <div className="field-row quick-add-meta-row">
                    {projects.length > 0 && (
                      <label className="field">
                        <span className="field-label">Project</span>
                        <select
                          className="select-compact"
                          value={projectId}
                          onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : "")}
                        >
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="field">
                      <span className="field-label">
                        <Clock size={11} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                        Estimate
                      </span>
                      <select
                        className="select-compact"
                        value={estimate}
                        onChange={(e) => setEstimate(Number(e.target.value))}
                      >
                        <option value={0}>None</option>
                        <option value={15}>15 min</option>
                        <option value={30}>30 min</option>
                        <option value={45}>45 min</option>
                        <option value={60}>1 hour</option>
                        <option value={90}>1.5 hours</option>
                        <option value={120}>2 hours</option>
                      </select>
                    </label>
                  </div>
                </>
              ) : (
                <>
                  <input
                    ref={titleInputRef}
                    type="text"
                    className="input input-full quick-add-title-input"
                    placeholder="Event title (e.g. Gym tomorrow 6pm-7pm)"
                    value={eventTitle}
                    onChange={(e) => {
                      setEventTitle(e.target.value);
                      setNlpDismissed(false);
                    }}
                    required
                  />
                  {parsedNlp && (
                    <div className="quick-chip-row" aria-label="Detected fields">
                      {parsedNlp.chips.map((chip) => (
                        <span
                          key={`${chip.key}-${chip.label}`}
                          className="quick-chip active"
                          style={{ cursor: "default", fontSize: 11.5 }}
                        >
                          {chip.label}
                        </span>
                      ))}
                      <button
                        type="button"
                        className="quick-chip"
                        style={{ fontSize: 11.5 }}
                        onClick={() => setNlpDismissed(true)}
                      >
                        Keep literal
                      </button>
                    </div>
                  )}

                  <div className="field-row quick-add-meta-row">
                    {writableCalendars.length > 0 && (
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
                    <label className="quick-allday-toggle">
                      <input
                        type="checkbox"
                        checked={allDay}
                        onChange={(e) => setAllDay(e.target.checked)}
                      />
                      <span>All-day event</span>
                    </label>
                  </div>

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

                  <div className="quick-add-location-wrap">
                    <MapPin size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                    <input
                      type="text"
                      className="input input-full"
                      placeholder="Location (optional)"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                    />
                  </div>

                  <div className="swatch-grid">
                    {EVENT_PALETTE.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        aria-label={c.name}
                        className={`swatch-btn ${colorHex.toUpperCase() === c.hex.toUpperCase() ? "selected" : ""}`}
                        style={{ background: c.hex }}
                        onClick={() => setColorHex(c.hex)}
                      />
                    ))}
                  </div>
                </>
              )}

              <div className="modal-footer quick-add-footer">
                <button type="button" className="btn" onClick={onClose}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting || (kind === "task" ? !taskTitle.trim() : !eventTitle.trim())}
                >
                  {submitting
                    ? "Saving..."
                    : kind === "task"
                      ? "Add task"
                      : "Create event"}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
