export type CalendarViewMode = "timeGridDay" | "timeGridWeek" | "dayGridMonth";
export type RecurrenceScope = "all" | "single" | "following";
export type LinkType = "time_block" | "deadline" | "related";
export type CompletionState = "none" | "open" | "partial" | "all_done";

export interface CalendarInfo {
  id: string;
  url: string;
  name: string;
  color_hex: string | null;
  read_only: boolean;
  ctag: string | null;
}

export interface LinkedTaskSummary {
  link_id: number;
  task_id: number;
  title: string;
  done: boolean;
  project_id: number | null;
  link_type: LinkType;
}

export interface LinkedEventSummary {
  link_id: number;
  event_uid: string;
  calendar_id: string;
  title: string | null;
  start: string | null;
  end: string | null;
  link_type: LinkType;
}

export interface CalendarEventItem {
  uid: string;
  calendar_id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  timezone: string | null;
  description: string | NoneOrStr;
  location: string | NoneOrStr;
  rrule: string | null;
  is_recurring: boolean;
  occurrence_start: string | null;
  is_exception: boolean;
  color_hex: string | null;
  icon: string | null;
  notes_md: string | null;
  linked_tasks: LinkedTaskSummary[];
  completion_state: CompletionState;
  linked_done_count: number;
  linked_total_count: number;
}

type NoneOrStr = string | null;

export interface ProjectInfo {
  id: number;
  title: string;
  hex_color: string | null;
  description: string | null;
}

export interface TaskItem {
  id: number;
  title: string;
  description: string | null;
  done: boolean;
  project_id: number;
  priority: number;
  due_date: string | null;
  labels: string[];
  linked_events: LinkedEventSummary[];
}

export interface UISettings {
  theme: "dark" | "light";
  timezone: string;
  clock_format: "12h" | "24h";
  week_start: 0 | 1;
  hidden_calendars: string[];
}

export const EVENT_PALETTE = [
  { name: "Cobalt", hex: "#5B8DEF" },
  { name: "Teal", hex: "#2EA89E" },
  { name: "Amber", hex: "#D99A3B" },
  { name: "Plum", hex: "#9A6FD6" },
  { name: "Rose", hex: "#D46A7E" },
  { name: "Sage", hex: "#56A36E" },
  { name: "Slate", hex: "#6E7B8B" },
  { name: "Coral", hex: "#DC7653" },
] as const;
