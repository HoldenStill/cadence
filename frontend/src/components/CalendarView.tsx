import { useMemo } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin, { type DropArg } from "@fullcalendar/interaction";
import type {
  DateSelectArg,
  DatesSetArg,
  EventClickArg,
  EventContentArg,
  EventDropArg,
  EventInput,
} from "@fullcalendar/core";
import type { EventResizeDoneArg } from "@fullcalendar/interaction";
import { Check, Link2, Repeat } from "lucide-react";
import type { CalendarEventItem, CalendarViewMode, UISettings } from "../types";

interface CalendarViewProps {
  className?: string;
  calendarRef: React.RefObject<FullCalendar>;
  view: CalendarViewMode;
  settings: UISettings;
  events: CalendarEventItem[];
  onDatesSet: (startIso: string, endIso: string, title: string) => void;
  onSelectSlot: (startIso: string, endIso: string, allDay: boolean) => void;
  onEventClick: (eventItem: CalendarEventItem) => void;
  onEventContextMenu: (eventItem: CalendarEventItem, x: number, y: number) => void;
  onEventDrop: (eventItem: CalendarEventItem, newStart: string, newEnd: string) => void;
  onEventResize: (eventItem: CalendarEventItem, newStart: string, newEnd: string) => void;
  onExternalTaskDrop: (taskId: number, startIso: string) => void;
  onToggleEventComplete: (eventItem: CalendarEventItem) => void;
}

export function CalendarView({
  className = "",
  calendarRef,
  view,
  settings,
  events,
  onDatesSet,
  onSelectSlot,
  onEventClick,
  onEventContextMenu,
  onEventDrop,
  onEventResize,
  onExternalTaskDrop,
  onToggleEventComplete,
}: CalendarViewProps) {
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

  function handleDatesSet(arg: DatesSetArg) {
    onDatesSet(arg.start.toISOString(), arg.end.toISOString(), arg.view.title);
  }

  function handleSelect(arg: DateSelectArg) {
    onSelectSlot(arg.start.toISOString(), arg.end.toISOString(), arg.allDay);
    arg.view.calendar.unselect();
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

  function handleDrop(arg: DropArg) {
    const taskIdStr = arg.draggedEl.getAttribute("data-task-id");
    if (!taskIdStr) return;
    onExternalTaskDrop(Number(taskIdStr), arg.date.toISOString());
  }

  function renderEventContent(arg: EventContentArg) {
    const item = arg.event.extendedProps.item as CalendarEventItem | undefined;
    if (!item) return <span>{arg.event.title}</span>;
    const hasLinks = item.linked_total_count > 0;
    const isAllDone = item.completion_state === "all_done";

    return (
      <div
        className={`fc-event-inner ${isAllDone ? "is-done" : ""}`}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onEventContextMenu(item, e.clientX, e.clientY);
        }}
      >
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

  return (
    <main className={`calendar-pane ${className}`}>
      <FullCalendar
        ref={calendarRef}
        plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
        initialView={view}
        headerToolbar={false}
        height="100%"
        nowIndicator
        editable
        selectable
        selectMirror
        droppable
        dayMaxEvents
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
        events={fcEvents}
        datesSet={handleDatesSet}
        select={handleSelect}
        eventClick={handleEventClick}
        eventDrop={handleEventDrop}
        eventResize={handleEventResize}
        drop={handleDrop}
        eventContent={renderEventContent}
      />
    </main>
  );
}
