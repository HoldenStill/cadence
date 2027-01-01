export type AppMode = "calendar" | "tasks" | "settings" | "search";
export type CalendarViewMode =
  | "timeGridDay"
  | "timeGrid3Day"
  | "timeGridWeek"
  | "dayGridMonth"
  | "agenda";
export type TasksLayoutMode = "list" | "kanban";
export type SmartListKey =
  | "all"
  | "inbox"
  | "today"
  | "upcoming"
  | "overdue"
  | "favorites"
  | "completed";
export type TaskSortKey = "manual" | "due_date" | "priority" | "title" | "created";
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
  source?: "native" | "subscription";
  ctag: string | null;
}

export interface ExternalCalendarItem {
  id: number;
  radicale_calendar_id: string;
  name: string;
  url: string;
  color_hex: string;
  refresh_minutes: number;
  enabled: boolean;
  etag: string | null;
  last_modified: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  events_count: number;
  created_at: string;
  updated_at: string;
}

export interface ExternalCalendarSyncResult {
  subscription: ExternalCalendarItem;
  status: "synced" | "not_modified" | "error";
  added: number;
  updated: number;
  removed: number;
  error: string | null;
}

export interface IcsImportResult {
  calendar_id: string;
  mode: "upsert" | "copy";
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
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
  reminder_minutes?: number[];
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

export interface TaskReminder {
  reminder?: string | null;
  relative_period: number;
  relative_to?: "due_date" | "start_date" | "end_date" | null;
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
  reminders?: TaskReminder[];
  linked_events: LinkedEventSummary[];
}

export type ThemePreset = "slate" | "forest" | "sand" | "nord" | "espresso" | "rosewood";
export type MotionMode = "system" | "full" | "reduced";

export interface UISettings {
  theme: "dark" | "light";
  theme_preset: ThemePreset;
  custom_accent: string;
  motion_mode: MotionMode;
  timezone: string;
  force_timezone: boolean;
  clock_format: "12h" | "24h";
  week_start: 0 | 1;
  working_hours_start: string;
  working_hours_end: string;
  default_event_duration: number;
  default_calendar_id: string;
  default_project_id: number | null;
  task_view_mode: "tree" | "flat";
  hidden_calendars: string[];
  sync_interval_seconds: number;
  grid_start_hour: number;
  ui_density: "comfortable" | "compact";
  web_notifications_enabled: boolean;
  default_event_lead_minutes: number;
}

export const FALLBACK_TIMEZONES = [
  "America/Chicago",
  "America/New_York",
  "America/Denver",
  "America/Los_Angeles",
  "America/Phoenix",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
];

export function getSupportedTimezones(): string[] {
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    const list = intl.supportedValuesOf?.("timeZone");
    if (list && list.length > 0) {
      return list.includes("UTC") ? list : ["UTC", ...list];
    }
  } catch {
    // ignore unsupported environments
  }
  return FALLBACK_TIMEZONES;
}

export const THEME_PRESETS: {
  id: ThemePreset;
  name: string;
  darkSwatch: [string, string, string];
  lightSwatch: [string, string, string];
}[] = [
  { id: "slate", name: "Slate", darkSwatch: ["#0f1216", "#161b22", "#5b8def"], lightSwatch: ["#f8fafc", "#ffffff", "#3b6fd8"] },
  { id: "forest", name: "Forest", darkSwatch: ["#0e1411", "#151f1a", "#5aa87d"], lightSwatch: ["#f3f7f4", "#ffffff", "#2f7d57"] },
  { id: "sand", name: "Sand", darkSwatch: ["#161310", "#201b16", "#d48c57"], lightSwatch: ["#f7f3ec", "#fffdf9", "#b86b35"] },
  { id: "nord", name: "Nord", darkSwatch: ["#242933", "#2e3440", "#88c0d0"], lightSwatch: ["#eceff4", "#f8f9fb", "#5e81ac"] },
  { id: "espresso", name: "Espresso", darkSwatch: ["#14110f", "#1e1916", "#c99654"], lightSwatch: ["#f6f2ee", "#fdfbf8", "#9e6b32"] },
  { id: "rosewood", name: "Rosewood", darkSwatch: ["#151114", "#1f191e", "#c97a93"], lightSwatch: ["#f9f4f6", "#fffcfd", "#a34f6b"] },
];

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

export const EVENT_REMINDER_PRESETS = [
  { label: "At start", minutes: 0 },
  { label: "5 min before", minutes: 5 },
  { label: "10 min before", minutes: 10 },
  { label: "15 min before", minutes: 15 },
  { label: "30 min before", minutes: 30 },
  { label: "1 hr before", minutes: 60 },
  { label: "2 hr before", minutes: 120 },
  { label: "1 day before", minutes: 1440 },
] as const;

export const TASK_REMINDER_PRESETS = [
  { label: "At due time", seconds: 0 },
  { label: "10 min before", seconds: -600 },
  { label: "30 min before", seconds: -1800 },
  { label: "1 hr before", seconds: -3600 },
  { label: "1 day before", seconds: -86400 },
  { label: "1 week before", seconds: -604800 },
] as const;
