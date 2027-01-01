import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Calendar, Clock, ExternalLink, X } from "lucide-react";
import { api } from "../api/client";
import type { CalendarInfo, LinkedEventSummary, TaskItem, UISettings } from "../types";
import { ESTIMATE_PRESETS } from "../types";
import { useModalA11y } from "../utils/modalA11y";
import { toLocalDateTimeInput } from "../utils/rrule";

interface ScheduleTaskPopoverProps {
  task: TaskItem;
  calendars: CalendarInfo[];
  settings: UISettings;
  onJumpToEvent?: (linked: LinkedEventSummary) => void;
  onConfirm: (payload: {
    task_id: number;
    start_datetime: string;
    duration_minutes: number;
    calendar_id: string | null;
    color_hex: string | null;
  }) => Promise<void>;
  onClose: () => void;
}

function localYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nextRoundedHour(): Date {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(0);
  d.setHours(d.getHours() + 1);
  return d;
}

export function ScheduleTaskPopover({
  task,
  calendars,
  settings,
  onJumpToEvent,
  onConfirm,
  onClose,
}: ScheduleTaskPopoverProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  useModalA11y(true, modalRef, onClose);

  const writableCalendars = useMemo(() => calendars.filter((c) => !c.read_only), [calendars]);
  const initialCal =
    settings.default_calendar_id &&
    writableCalendars.some((c) => c.id === settings.default_calendar_id)
      ? settings.default_calendar_id
      : writableCalendars[0]?.id || "";

  const defaultDur =
    task.estimate_minutes && task.estimate_minutes > 0
      ? task.estimate_minutes
      : settings.default_event_duration || 60;

  const [startLocal, setStartLocal] = useState(() =>
    toLocalDateTimeInput(nextRoundedHour().toISOString()),
  );
  const [duration, setDuration] = useState<number>(defaultDur);
  const [calendarId, setCalendarId] = useState<string>(initialCal);
  const [loadingSlot, setLoadingSlot] = useState(true);
  const [slotHint, setSlotHint] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    const findSuggestion = async () => {
      try {
        const now = new Date();
        const today = localYmd(now);
        const whStart = settings.working_hours_start || "09:00";
        const whEnd = settings.working_hours_end || "17:00";
        const slots = await api.findFreeSlots({
          date: today,
          duration_minutes: defaultDur,
          working_hours_start: whStart,
          working_hours_end: whEnd,
        });
        const minMs = now.getTime() + 5 * 60_000;
        for (const s of slots) {
          const sMs = Date.parse(s.start);
          const eMs = Date.parse(s.end);
          if (Number.isNaN(sMs) || Number.isNaN(eMs)) continue;
          const candidateMs = Math.max(sMs, Math.ceil(minMs / (15 * 60_000)) * 15 * 60_000);
          if (eMs - candidateMs >= defaultDur * 60_000) {
            if (!active) return;
            setStartLocal(toLocalDateTimeInput(new Date(candidateMs).toISOString()));
            setSlotHint("Suggested next free slot today");
            return;
          }
        }
        // Today's working hours have no room — suggest tomorrow morning
        const tom = new Date(now);
        tom.setDate(tom.getDate() + 1);
        const [h, m] = whStart.split(":").map(Number);
        tom.setHours(h || 9, m || 0, 0, 0);
        if (!active) return;
        setStartLocal(toLocalDateTimeInput(tom.toISOString()));
        setSlotHint("Today's working hours are full — suggesting tomorrow");
      } catch {
        // Keep rounded next-hour fallback silently
      } finally {
        if (active) setLoadingSlot(false);
      }
    };
    void findSuggestion();
    return () => {
      active = false;
    };
  }, [defaultDur, settings.working_hours_start, settings.working_hours_end]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!startLocal || submitting) return;
    const dt = new Date(startLocal);
    if (Number.isNaN(dt.getTime())) return;
    setSubmitting(true);
    try {
      await onConfirm({
        task_id: task.id,
        start_datetime: dt.toISOString(),
        duration_minutes: duration,
        calendar_id: calendarId || null,
        color_hex: task.hex_color || null,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal schedule-popover"
        role="dialog"
        aria-modal="true"
        aria-label={`Schedule ${task.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Calendar size={16} style={{ flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              Schedule task
            </span>
          </span>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ gap: 12 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{task.title}</div>

            {task.linked_events.length > 0 && (
              <div className="schedule-existing-warning">
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                  Already scheduled ({task.linked_events.length} block
                  {task.linked_events.length === 1 ? "" : "s"})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {task.linked_events.map((le) => (
                    <div key={le.link_id} className="schedule-existing-row">
                      <span className="tabular" style={{ fontSize: 12, flex: 1 }}>
                        {le.start ? le.start.slice(0, 16).replace("T", " ") : le.title || le.event_uid}
                      </span>
                      {onJumpToEvent && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ height: 24, fontSize: 11.5, padding: "0 7px" }}
                          onClick={() => {
                            onJumpToEvent(le);
                            onClose();
                          }}
                        >
                          <ExternalLink size={11} /> Jump
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="field">
              <span className="field-label">Start time</span>
              <input
                type="datetime-local"
                className="input input-full tabular"
                value={startLocal}
                onChange={(e) => {
                  setStartLocal(e.target.value);
                  setSlotHint(null);
                }}
                required
              />
              {(loadingSlot || slotHint) && (
                <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  {loadingSlot ? "Checking free slots..." : slotHint}
                </span>
              )}
            </label>

            <div className="field-row">
              <label className="field">
                <span className="field-label">
                  <Clock size={11} style={{ verticalAlign: "-1px", marginRight: 3 }} />
                  Duration
                </span>
                <select
                  className="select-compact"
                  value={String(duration)}
                  onChange={(e) => setDuration(Number(e.target.value))}
                >
                  {ESTIMATE_PRESETS.filter((p) => p.minutes > 0).map((p) => (
                    <option key={p.minutes} value={String(p.minutes)}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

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
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting
                ? "Scheduling..."
                : task.linked_events.length > 0
                  ? "Add another session"
                  : "Schedule"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
