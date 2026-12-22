export type AppMode = "calendar" | "tasks";
export type CalendarViewMode = "timeGridDay" | "timeGridWeek" | "dayGridMonth";
export type TasksLayoutMode = "list" | "kanban";
export type SmartListKey =
  | "all"
  | "inbox"
  | "today"
  | "upcoming"
  | "overdue"
  | "favorites"
  | "completed";
export type TaskSortKey = "due_date" | "priority" | "title" | "created";
export type TaskGroupKey = "none" | "project" | "priority" | "due_date";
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
  description: string | null;
  location: string | null;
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

export interface ProjectInfo {
  id: number;
  title: string;
  hex_color: string | null;
  description: string | null;
  is_archived: boolean;
  is_favorite: boolean;
  kanban_view_id: number | null;
}

export interface LabelItem {
  id: number;
  title: string;
  hex_color: string | null;
}

export interface SubtaskItem {
  id: number;
  title: string;
  done: boolean;
  project_id: number;
}

export interface BucketItem {
  id: number;
  title: string;
  position: number;
  project_view_id: number;
  is_done_bucket: boolean;
}

export interface TaskItem {
  id: number;
  title: string;
  description: string | null;
  done: boolean;
  project_id: number;
  priority: number;
  due_date: string | null;
  hex_color: string | null;
  is_favorite: boolean;
  repeat_after: number;
  repeat_mode: number;
  bucket_id: number;
  estimate_minutes: number | null;
  parent_task_id: number | null;
  parent_task_title: string | null;
  created: string | null;
  labels: string[];
  label_items: LabelItem[];
  subtasks: SubtaskItem[];
  linked_events: LinkedEventSummary[];
}

export interface UISettings {
  theme: "dark" | "light";
  timezone: string;
  clock_format: "12h" | "24h";
  week_start: 0 | 1;
  task_view_mode: "tree" | "flat";
  hidden_calendars: string[];
}

export type SharePrivacy = "full" | "busy";
export type ShareCalendarPrivacy = "inherit" | "full" | "busy";

export interface ShareFeedCalendarItem {
  calendar_id: string;
  privacy: ShareCalendarPrivacy;
}

export interface ShareFeedItem {
  id: number;
  token: string;
  name: string;
  color_hex: string | null;
  default_privacy: SharePrivacy;
  calendars: ShareFeedCalendarItem[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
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

export const PRIORITY_LABELS: Record<number, { label: string; color: string }> = {
  0: { label: "None", color: "var(--text-muted)" },
  1: { label: "Low", color: "#6E7B8B" },
  2: { label: "Medium", color: "#5B8DEF" },
  3: { label: "High", color: "#D99A3B" },
  4: { label: "Urgent", color: "#E5534B" },
  5: { label: "Critical", color: "#E5534B" },
};

export const ESTIMATE_PRESETS = [
  { label: "None", minutes: 0 },
  { label: "15m", minutes: 15 },
  { label: "30m", minutes: 30 },
  { label: "45m", minutes: 45 },
  { label: "1h", minutes: 60 },
  { label: "1.5h", minutes: 90 },
  { label: "2h", minutes: 120 },
  { label: "3h", minutes: 180 },
  { label: "4h", minutes: 240 },
] as const;
