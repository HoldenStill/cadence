import { memo, useMemo, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin, {
  type DateClickArg,
  type DropArg,
  type EventDragStartArg,
  type EventDragStopArg,
  type EventResizeDoneArg,
} from "@fullcalendar/interaction";
import type {
  DateSelectArg,
  DatesSetArg,
  EventClickArg,
  EventContentArg,
  EventDropArg,
  EventInput,
  EventMountArg,
} from "@fullcalendar/core";
import { CalendarDays, Check, Link2, MapPin, Plus, Repeat } from "lucide-react";
import type { CalendarEventItem, CalendarViewMode, UISettings } from "../types";

interface CalendarViewProps {
  className?: string;
  calendarRef: React.RefObject<FullCalendar>;
  view: CalendarViewMode;
  settings: UISettings;
  events: CalendarEventItem[];
  onDatesSet: (startIso: string, endIso: string, title: string) => void;
  onSelectSlot: (startIso: string, endIso: string, allDay: boolean) => void;
  onSlotContextMenu?: (x: number, y: number, startIso?: string) => void;
  onEventClick: (eventItem: CalendarEventItem) => void;
  onEventContextMenu: (eventItem: CalendarEventItem, x: number, y: number) => void;
  onEventDrop: (eventItem: CalendarEventItem, newStart: string, newEnd: string) => void;
  onEventResize: (eventItem: CalendarEventItem, newStart: string, newEnd: string) => void;
  onEventDragStart?: (eventItem: CalendarEventItem) => void;
  onEventDragStop?: (eventItem: CalendarEventItem, clientX: number, clientY: number) => void;
  onExternalTaskDrop: (taskId: number, startIso: string) => void;
  onToggleEventComplete: (eventItem: CalendarEventItem) => void;
  onSwipePrev?: () => void;
  onSwipeNext?: () => void;
  onQuickAddAtDate?: (dateYmd: string) => void;
}

function localYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function markerYmd(d: Date, forceTimezone: boolean): string {
  // FullCalendar represents day-cell markers as UTC midnight when a named timeZone is set,
  // and as local midnight when timeZone is "local".
  return forceTimezone ? d.toISOString().slice(0, 10) : localYmd(d);
}

function formatEventTime(ev: CalendarEventItem, clockFormat: "12h" | "24h"): string {
  if (ev.all_day) return "All day";
  const opts: Intl.DateTimeFormatOptions = {
    hour: clockFormat === "12h" ? "numeric" : "2-digit",
    minute: "2-digit",
    hour12: clockFormat === "12h",
  };
  const s = new Date(ev.start);
  const e = new Date(ev.end);
  if (Number.isNaN(s.getTime())) return "";
  const sStr = s.toLocaleTimeString([], opts);
  if (Number.isNaN(e.getTime())) return sStr;
  return `${sStr} – ${e.toLocaleTimeString([], opts)}`;
}

function formatDayHeading(ymd: string): { label: string; isToday: boolean } {
  const today = localYmd(new Date());
  const tom = new Date();
  tom.setDate(tom.getDate() + 1);
  const tomYmd = localYmd(tom);
  const [y, m, d] = ymd.split("-").map(Number);
  const dateObj = new Date(y, (m || 1) - 1, d || 1);
  const pretty = dateObj.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  if (ymd === today) return { label: `Today · ${pretty}`, isToday: true };
  if (ymd === tomYmd) return { label: `Tomorrow · ${pretty}`, isToday: false };
  return {
    label: dateObj.toLocaleDateString([], {
      weekday: "long",
      month: "short",
      day: "numeric",
    }),
    isToday: false,
  };
}

export const CalendarView = memo(function CalendarView({
  className = "",
  calendarRef,
  view,
  settings,
  events,
  onDatesSet,
  onSelectSlot,
  onSlotContextMenu,
  onEventClick,
  onEventContextMenu,
  onEventDrop,
  onEventResize,
  onEventDragStart,
  onEventDragStop,
  onExternalTaskDrop,
  onToggleEventComplete,
  onSwipePrev,
  onSwipeNext,
  onQuickAddAtDate,
}: CalendarViewProps) {
  const ctxHandlersRef = useRef(new WeakMap<HTMLElement, (e: MouseEvent) => void>());
  const swipeSurfaceRef = useRef<HTMLDivElement>(null);
  const swipeTimerRef = useRef<number | null>(null);
  const swipeRef = useRef<{
    x: number;
    y: number;
    t: number;
    dx: number;
    axis: "pending" | "h" | "v";
  } | null>(null);
  const [selectedMonthDay, setSelectedMonthDay] = useState<string>(() => localYmd(new Date()));

  const fcEvents: EventInput[] = useMemo(
    () =>
      events.map((ev) => {
        const color = ev.color_hex || "#5B8DEF";
        return {
          id: `${ev.uid}::${ev.occurrence_start || ev.start}`,
          title: ev.title,
          start: ev.start,
          end: ev.end,
          allDay: ev.all_day,
          backgroundColor: `${color}CC`,
          borderColor: color,
          textColor: "#FFFFFF",
          extendedProps: { item: ev },
        };
      }),
    [events],
  );

  // Events grouped by local YYYY-MM-DD (spanning multi-day events across every covered day)
  const eventsByDay = useMemo(() => {
    type AgendaEntry = { ev: CalendarEventItem; dayIndex: number; totalDays: number };
    const map = new Map<string, AgendaEntry[]>();
    const addDaysYmd = (ymd: string, delta: number): string => {
      const [y, m, d] = ymd.split("-").map(Number);
      const dt = new Date(y, (m || 1) - 1, (d || 1) + delta);
      return localYmd(dt);
    };
    const diffDays = (a: string, b: string): number => {
      const [ay, am, ad] = a.split("-").map(Number);
      const [by, bm, bd] = b.split("-").map(Number);
      const utcA = Date.UTC(ay, (am || 1) - 1, ad || 1);
      const utcB = Date.UTC(by, (bm || 1) - 1, bd || 1);
      return Math.round((utcB - utcA) / 86_400_000);
    };
    const sorted = [...events].sort((a, b) => {
      if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
      return a.start.localeCompare(b.start);
    });
    for (const ev of sorted) {
      if (ev.all_day) {
        const startYmd = ev.start.slice(0, 10);
        if (!startYmd) continue;
        // RFC 5545 DTEND for all-day events is exclusive
        const endRaw = ev.end ? ev.end.slice(0, 10) : "";
        const span = Math.max(1, endRaw ? Math.min(diffDays(startYmd, endRaw), 62) : 1);
        for (let i = 0; i < span; i++) {
          const k = addDaysYmd(startYmd, i);
          map.set(k, [...(map.get(k) || []), { ev, dayIndex: i + 1, totalDays: span }]);
        }
      } else {
        const sDt = new Date(ev.start);
        const startYmd = Number.isNaN(sDt.getTime()) ? ev.start.slice(0, 10) : localYmd(sDt);
        if (!startYmd) continue;
        const eDt = new Date(ev.end);
        const endYmd =
          !Number.isNaN(eDt.getTime()) && !Number.isNaN(sDt.getTime())
            ? localYmd(new Date(eDt.getTime() - 1))
            : startYmd;
        const span = Math.max(1, Math.min(diffDays(startYmd, endYmd) + 1, 31));
        for (let i = 0; i < span; i++) {
          const k = addDaysYmd(startYmd, i);
          map.set(k, [...(map.get(k) || []), { ev, dayIndex: i + 1, totalDays: span }]);
        }
      }
    }
    return map;
  }, [events]);

  const agendaDays = useMemo(() => {
    return Array.from(eventsByDay.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ymd, items]) => ({ ymd, ...formatDayHeading(ymd), items }));
  }, [eventsByDay]);

  const selectedDayEvents = useMemo(
    () => eventsByDay.get(selectedMonthDay) || [],
    [eventsByDay, selectedMonthDay],
  );

  const selectedDayHeading = useMemo(
    () => formatDayHeading(selectedMonthDay),
    [selectedMonthDay],
  );

  function handleDatesSet(arg: DatesSetArg) {
    onDatesSet(arg.start.toISOString(), arg.end.toISOString(), arg.view.title);
  }

  function handleSelect(arg: DateSelectArg) {
    // On mobile Month view, tapping a day selects it for the bottom preview instead of popping New Event
    if (
      typeof window !== "undefined" &&
      window.innerWidth <= 768 &&
      arg.view.type === "dayGridMonth"
    ) {
      setSelectedMonthDay(arg.startStr.slice(0, 10));
      arg.view.calendar.unselect();
      return;
    }
    onSelectSlot(arg.start.toISOString(), arg.end.toISOString(), arg.allDay);
    arg.view.calendar.unselect();
  }

  function handleDateClick(arg: DateClickArg) {
    const ymd = arg.dateStr.slice(0, 10);
    setSelectedMonthDay(ymd);
  }

  function handleEventClick(arg: EventClickArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (item) onEventClick(item);
  }

  function handleEventDrop(arg: EventDropArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (!item || !arg.event.start) return;
    const end = arg.event.end || new Date(arg.event.start.getTime() + 60 * 60 * 1000);
    onEventDrop(item, arg.event.start.toISOString(), end.toISOString());
    if (item.is_recurring) arg.revert();
  }

  function handleEventResize(arg: EventResizeDoneArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (!item || !arg.event.start || !arg.event.end) return;
    onEventResize(item, arg.event.start.toISOString(), arg.event.end.toISOString());
    if (item.is_recurring) arg.revert();
  }

  function handleEventDragStart(arg: EventDragStartArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (item) onEventDragStart?.(item);
  }

  function handleEventDragStop(arg: EventDragStopArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (item) onEventDragStop?.(item, arg.jsEvent.clientX, arg.jsEvent.clientY);
  }

  function handleDrop(arg: DropArg) {
    const taskIdStr = arg.draggedEl.getAttribute("data-task-id");
    if (!taskIdStr) return;
    onExternalTaskDrop(Number(taskIdStr), arg.date.toISOString());
  }

  function handleEventDidMount(arg: EventMountArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (!item) return;
    const listener = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onEventContextMenu(item, e.clientX, e.clientY);
    };
    arg.el.addEventListener("contextmenu", listener);
    ctxHandlersRef.current.set(arg.el, listener);
  }

  function handleEventWillUnmount(arg: EventMountArg) {
    const listener = ctxHandlersRef.current.get(arg.el);
    if (listener) {
      arg.el.removeEventListener("contextmenu", listener);
      ctxHandlersRef.current.delete(arg.el);
    }
  }

  function handleContainerContextMenu(e: React.MouseEvent<HTMLElement>) {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".fc-event")) return;
    if (!onSlotContextMenu) return;
    e.preventDefault();
    const cell = target?.closest("[data-date]");
    const dateAttr = cell?.getAttribute("data-date") || undefined;
    const slotTime = target?.closest("[data-time]")?.getAttribute("data-time") || undefined;
    let startIso: string | undefined;
    if (dateAttr && slotTime) {
      startIso = `${dateAttr}T${slotTime}`;
    } else if (dateAttr) {
      startIso = dateAttr.includes("T") ? dateAttr : `${dateAttr}T09:00:00`;
    }
    onSlotContextMenu(e.clientX, e.clientY, startIso);
  }

  function applySwipeTransform(tx: string, opacity: string, transition: string) {
    const el = swipeSurfaceRef.current;
    if (!el) return;
    el.style.transition = transition;
    el.style.transform = tx;
    el.style.opacity = opacity;
  }

  function handleTouchStart(e: React.TouchEvent<HTMLElement>) {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    // Skip swipe navigation on horizontally-scrollable week grid or while dragging events
    if (
      target?.closest(".fc-timeGridWeek-view") ||
      target?.closest(".fc-event") ||
      target?.closest("button") ||
      target?.closest("input")
    ) {
      return;
    }
    if (swipeTimerRef.current !== null) {
      window.clearTimeout(swipeTimerRef.current);
      swipeTimerRef.current = null;
    }
    swipeRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: performance.now(),
      dx: 0,
      axis: "pending",
    };
  }

  function handleTouchMove(e: React.TouchEvent<HTMLElement>) {
    const st = swipeRef.current;
    if (!st || e.touches.length !== 1 || st.axis === "v") return;
    const dx = e.touches[0].clientX - st.x;
    const dy = e.touches[0].clientY - st.y;
    if (st.axis === "pending") {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.25) {
        st.axis = "h";
      } else {
        st.axis = "v";
        return;
      }
    }
    st.dx = dx;
    const damped = dx * 0.48;
    const fade = 1 - Math.min(Math.abs(dx) / 520, 0.28);
    applySwipeTransform(`translate3d(${damped}px, 0, 0)`, String(fade), "none");
  }

  function handleTouchEnd() {
    const st = swipeRef.current;
    swipeRef.current = null;
    if (!st || st.axis !== "h") return;
    const dt = Math.max(1, performance.now() - st.t);
    const velocity = Math.abs(st.dx) / dt;
    const shouldCommit = Math.abs(st.dx) >= 60 || (Math.abs(st.dx) >= 28 && velocity > 0.35);

    if (!shouldCommit) {
      applySwipeTransform(
        "translate3d(0, 0, 0)",
        "1",
        "transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease",
      );
      return;
    }

    const dir = st.dx < 0 ? 1 : -1; // 1 = next, -1 = prev
    applySwipeTransform(
      `translate3d(${dir * -45}%, 0, 0)`,
      "0",
      "transform 115ms cubic-bezier(0.32, 0.72, 0, 1), opacity 110ms ease",
    );
    swipeTimerRef.current = window.setTimeout(() => {
      if (dir === 1) onSwipeNext?.();
      else onSwipePrev?.();
      applySwipeTransform(`translate3d(${dir * 26}%, 0, 0)`, "0", "none");
      // Force layout before animating into resting position
      void swipeSurfaceRef.current?.offsetWidth;
      applySwipeTransform(
        "translate3d(0, 0, 0)",
        "1",
        "transform 210ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease",
      );
      swipeTimerRef.current = null;
    }, 115);
  }

  function renderEventContent(arg: EventContentArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (!item) return <span>{arg.event.title}</span>;
    const hasLinks = item.linked_total_count > 0;
    const isAllDone = item.completion_state === "all_done";

    return (
      <div className={`fc-event-inner ${isAllDone ? "is-done" : ""}`}>
        {hasLinks && (
          <button
            type="button"
            className={`fc-event-check ${isAllDone ? "checked" : ""}`}
            aria-label={isAllDone ? "Mark linked tasks incomplete" : "Complete linked tasks"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleEventComplete(item);
            }}
          >
            {isAllDone && <Check size={9} strokeWidth={3} />}
          </button>
        )}
        <span className="fc-event-label">{item.title}</span>
        {item.is_recurring && <Repeat size={10} style={{ flexShrink: 0, opacity: 0.85 }} />}
        {hasLinks && (
          <span className="fc-event-badge">
            {item.linked_total_count > 1 ? (
              `${item.linked_done_count}/${item.linked_total_count}`
            ) : (
              <Link2 size={9} />
            )}
          </span>
        )}
      </div>
    );
  }

  function renderAgendaCard(
    entry: { ev: CalendarEventItem; dayIndex: number; totalDays: number },
    dayKey = "",
  ) {
    const { ev, dayIndex, totalDays } = entry;
    const color = ev.color_hex || "#5B8DEF";
    const hasLinks = ev.linked_total_count > 0;
    const isAllDone = ev.completion_state === "all_done";
    return (
      <div
        key={`${dayKey}::${ev.uid}::${ev.occurrence_start || ev.start}`}
        className={`agenda-event-card ${isAllDone ? "is-done" : ""}`}
        style={{ "--agenda-color": color } as React.CSSProperties}
        onClick={() => onEventClick(ev)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onEventClick(ev);
          }
        }}
      >
        <span className="agenda-color-bar" aria-hidden="true" />
        <div className="agenda-event-main">
          <div className="agenda-event-top">
            <span className="agenda-event-title">{ev.title}</span>
            {totalDays > 1 && (
              <span className="chip tabular" style={{ fontSize: 10.5, padding: "1px 6px", flexShrink: 0 }}>
                Day {dayIndex}/{totalDays}
              </span>
            )}
            {ev.is_recurring && <Repeat size={12} style={{ color: "var(--text-muted)", flexShrink: 0 }} />}
          </div>
          <div className="agenda-event-meta tabular">
            <span>{formatEventTime(ev, settings.clock_format)}</span>
            {ev.location && (
              <span className="agenda-event-loc">
                <MapPin size={11} /> {ev.location}
              </span>
            )}
            {hasLinks && (
              <span className="agenda-event-badge">
                <Link2 size={10} /> {ev.linked_done_count}/{ev.linked_total_count}
              </span>
            )}
          </div>
        </div>
        {hasLinks && (
          <button
            type="button"
            className={`task-check ${isAllDone ? "checked" : ""}`}
            aria-label={isAllDone ? "Mark linked tasks incomplete" : "Complete linked tasks"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleEventComplete(ev);
            }}
          >
            {isAllDone && <Check size={11} strokeWidth={3} />}
          </button>
        )}
      </div>
    );
  }

  const fcInitialView = view === "agenda" ? "dayGridMonth" : view;

  return (
    <main
      className={`calendar-pane ${view === "dayGridMonth" ? "is-month-view" : ""} ${view === "agenda" ? "is-agenda-view" : ""} ${className}`}
      onContextMenu={handleContainerContextMenu}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div ref={swipeSurfaceRef} className="calendar-swipe-surface">
      <div className={`fc-shell ${view === "agenda" ? "fc-shell-hidden" : ""}`}>
        <FullCalendar
          ref={calendarRef}
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView={fcInitialView}
          views={{
            timeGrid3Day: {
              type: "timeGrid",
              duration: { days: 3 },
              buttonText: "3-Day",
            },
          }}
          headerToolbar={false}
          height="100%"
          nowIndicator
          editable
          selectable
          selectMirror
          droppable
          dayMaxEvents
          scrollTime={`${String(settings.grid_start_hour ?? 6).padStart(2, "0")}:00:00`}
          firstDay={settings.week_start}
          timeZone={settings.force_timezone ? settings.timezone : "local"}
          businessHours={{
            daysOfWeek: [1, 2, 3, 4, 5],
            startTime: settings.working_hours_start || "09:00",
            endTime: settings.working_hours_end || "17:00",
          }}
          slotLabelFormat={{
            hour: settings.clock_format === "12h" ? "numeric" : "2-digit",
            minute: "2-digit",
            hour12: settings.clock_format === "12h",
          }}
          eventTimeFormat={{
            hour: settings.clock_format === "12h" ? "numeric" : "2-digit",
            minute: "2-digit",
            hour12: settings.clock_format === "12h",
          }}
          dayCellClassNames={(arg) =>
            markerYmd(arg.date, Boolean(settings.force_timezone)) === selectedMonthDay
              ? ["mobile-selected-day"]
              : []
          }
          events={fcEvents}
          datesSet={handleDatesSet}
          select={handleSelect}
          dateClick={handleDateClick}
          eventClick={handleEventClick}
          eventDrop={handleEventDrop}
          eventResize={handleEventResize}
          eventDragStart={handleEventDragStart}
          eventDragStop={handleEventDragStop}
          eventDidMount={handleEventDidMount}
          eventWillUnmount={handleEventWillUnmount}
          drop={handleDrop}
          eventContent={renderEventContent}
        />
      </div>

      {/* Native iOS-style Month Day Preview (shown on mobile below Month grid) */}
      {view === "dayGridMonth" && (
        <section className="mobile-month-agenda" aria-label={`Events for ${selectedDayHeading.label}`}>
          <div className="mobile-month-agenda-header">
            <span className={selectedDayHeading.isToday ? "is-today" : ""}>
              {selectedDayHeading.label}
            </span>
            {onQuickAddAtDate && (
              <button
                type="button"
                className="btn btn-ghost mobile-month-add-btn"
                onClick={() => onQuickAddAtDate(selectedMonthDay)}
              >
                <Plus size={14} /> Add
              </button>
            )}
          </div>
          <div className="mobile-month-agenda-list">
            {selectedDayEvents.length > 0 ? (
              selectedDayEvents.map((entry) => renderAgendaCard(entry, selectedMonthDay))
            ) : (
              <div className="agenda-empty-day">No events scheduled</div>
            )}
          </div>
        </section>
      )}

      {/* Full Agenda / Schedule list view */}
      {view === "agenda" && (
        <section className="agenda-view" aria-label="Schedule agenda">
          {agendaDays.length > 0 ? (
            agendaDays.map((day) => (
              <div key={day.ymd} className="agenda-day-group">
                <div className={`agenda-day-header ${day.isToday ? "is-today" : ""}`}>
                  <span>{day.label}</span>
                  <span className="nav-count tabular">{day.items.length}</span>
                </div>
                <div className="agenda-day-list">
                  {day.items.map((entry) => renderAgendaCard(entry, day.ymd))}
                </div>
              </div>
            ))
          ) : (
            <div className="empty-state">
              <CalendarDays size={30} style={{ opacity: 0.45 }} />
              <div>No events in this date range.</div>
              {onQuickAddAtDate && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onQuickAddAtDate(localYmd(new Date()))}
                >
                  <Plus size={14} /> New event
                </button>
              )}
            </div>
          )}
        </section>
      )}
      </div>
    </main>
  );
});
