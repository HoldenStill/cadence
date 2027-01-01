"""Pydantic request and response models for Cadence API."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

RecurrenceScope = Literal["all", "single", "following"]
LinkType = Literal["time_block", "deadline", "related"]
CompletionState = Literal["none", "open", "partial", "all_done"]


class LoginRequest(BaseModel):
    password: str


class PasswordChangeRequest(BaseModel):
    current_password: str
    new_password: str = Field(..., min_length=8, max_length=256)


class PasswordResetRequest(BaseModel):
    current_password: str


class CalendarInfo(BaseModel):
    id: str
    url: str
    name: str
    color_hex: str | None = None
    read_only: bool = False
    source: Literal["native", "subscription"] = "native"
    ctag: str | None = None


class CalendarCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    color_hex: str = Field(default="#5B8DEF", pattern=r"^#[0-9A-Fa-f]{6}$")
    slug: str | None = None


class CalendarUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class LinkedTaskSummary(BaseModel):
    link_id: int
    task_id: int
    title: str
    done: bool
    project_id: int | None = None
    link_type: LinkType = "time_block"


class LinkedEventSummary(BaseModel):
    link_id: int
    event_uid: str
    calendar_id: str
    title: str | None = None
    start: str | None = None
    end: str | None = None
    link_type: LinkType = "time_block"


class EventOut(BaseModel):
    uid: str
    calendar_id: str
    title: str
    start: str
    end: str
    all_day: bool = False
    timezone: str | None = None
    description: str | None = None
    location: str | None = None
    rrule: str | None = None
    is_recurring: bool = False
    occurrence_start: str | None = None
    is_exception: bool = False
    color_hex: str | None = None
    icon: str | None = None
    notes_md: str | None = None
    reminder_minutes: list[int] = Field(default_factory=list)
    linked_tasks: list[LinkedTaskSummary] = Field(default_factory=list)
    completion_state: CompletionState = "none"
    linked_done_count: int = 0
    linked_total_count: int = 0


class EventCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=500)
    start_datetime: str
    end_datetime: str
    calendar_id: str | None = None
    all_day: bool = False
    rrule: str | None = None
    timezone: str | None = None
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None
    location: str | None = None
    icon: str | None = None
    notes_md: str | None = None
    reminder_minutes: list[int] | None = None


class EventUpdate(BaseModel):
    calendar_id: str | None = None
    target_calendar_id: str | None = None
    scope: RecurrenceScope = "all"
    occurrence_start: str | None = None
    title: str | None = None
    start_datetime: str | None = None
    end_datetime: str | None = None
    all_day: bool | None = None
    rrule: str | None = None
    timezone: str | None = None
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None
    location: str | None = None
    icon: str | None = None
    notes_md: str | None = None
    reminder_minutes: list[int] | None = None


class ProjectOut(BaseModel):
    id: int
    title: str
    hex_color: str | None = None
    description: str | None = None
    is_archived: bool = False
    is_favorite: bool = False
    kanban_view_id: int | None = None


class ProjectCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    hex_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None


class ProjectUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    hex_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None
    is_archived: bool | None = None
    is_favorite: bool | None = None


class LabelOut(BaseModel):
    id: int
    title: str
    hex_color: str | None = None


class LabelCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=80)
    hex_color: str = Field(default="#5B8DEF", pattern=r"^#[0-9A-Fa-f]{6}$")


class LabelUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=80)
    hex_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class SubtaskOut(BaseModel):
    id: int
    title: str
    done: bool = False
    project_id: int = 1


class SubtaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=500)
    project_id: int | None = None
    hex_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    due_date: str | None = None


class TaskParentUpdate(BaseModel):
    parent_task_id: int | None = None


class BucketOut(BaseModel):
    id: int
    title: str
    position: float = 0
    project_view_id: int
    is_done_bucket: bool = False


class BucketCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=80)


class BucketUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=80)
    position: float | None = None


class BucketReorderRequest(BaseModel):
    task_ids: list[int] = Field(..., min_length=1)


class TaskReminder(BaseModel):
    reminder: str | None = None
    relative_period: int = 0
    relative_to: Literal["due_date", "start_date", "end_date"] | None = None


class TaskOut(BaseModel):
    id: int
    title: str
    description: str | None = None
    done: bool = False
    project_id: int
    priority: int = 0
    due_date: str | None = None
    hex_color: str | None = None
    is_favorite: bool = False
    repeat_after: int = 0
    repeat_mode: int = 0
    bucket_id: int = 0
    estimate_minutes: int | None = None
    parent_task_id: int | None = None
    parent_task_title: str | None = None
    created: str | None = None
    labels: list[str] = Field(default_factory=list)
    label_items: list[LabelOut] = Field(default_factory=list)
    subtasks: list[SubtaskOut] = Field(default_factory=list)
    reminders: list[TaskReminder] = Field(default_factory=list)
    linked_events: list[LinkedEventSummary] = Field(default_factory=list)


class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=500)
    project_id: int | None = None
    description: str | None = None
    due_date: str | None = None
    hex_color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    priority: int | None = Field(default=None, ge=0, le=5)
    is_favorite: bool | None = None
    repeat_after: int | None = Field(default=None, ge=0)
    repeat_mode: int | None = Field(default=None, ge=0, le=2)
    estimate_minutes: int | None = Field(default=None, ge=5, le=1440)
    labels: list[str] | None = None
    label_ids: list[int] | None = None
    reminders: list[TaskReminder] | None = None


class TaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    due_date: str | None = None
    hex_color: str | None = None
    priority: int | None = Field(default=None, ge=0, le=5)
    done: bool | None = None
    project_id: int | None = None
    is_favorite: bool | None = None
    repeat_after: int | None = Field(default=None, ge=0)
    repeat_mode: int | None = Field(default=None, ge=0, le=2)
    bucket_id: int | None = None
    estimate_minutes: int | None = Field(default=None, ge=0, le=1440)
    reminders: list[TaskReminder] | None = None
    cascade_subtasks_project: bool = False


class LinkCreate(BaseModel):
    task_id: int
    event_uid: str
    calendar_id: str | None = None
    link_type: LinkType = "time_block"


class ScheduleTaskRequest(BaseModel):
    task_id: int
    start_datetime: str
    duration_minutes: int = Field(default=60, ge=5, le=1440)
    calendar_id: str | None = None
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class FreeSlot(BaseModel):
    start: str
    end: str
    duration_minutes: int


ThemePreset = Literal["slate", "forest", "sand", "nord", "espresso", "rosewood"]
MotionMode = Literal["system", "full", "reduced"]


class SettingsPayload(BaseModel):
    theme: Literal["dark", "light"] | None = None
    theme_preset: ThemePreset | None = None
    custom_accent: str | None = Field(default=None, pattern=r"^(#[0-9A-Fa-f]{6})?$")
    motion_mode: MotionMode | None = None
    timezone: str | None = None
    force_timezone: bool | None = None
    clock_format: Literal["12h", "24h"] | None = None
    week_start: Literal[0, 1] | None = None
    working_hours_start: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    working_hours_end: str | None = Field(default=None, pattern=r"^\d{2}:\d{2}$")
    default_event_duration: int | None = Field(default=None, ge=15, le=240)
    default_calendar_id: str | None = None
    default_project_id: int | None = None
    task_view_mode: Literal["tree", "flat"] | None = None
    hidden_calendars: list[str] | None = None
    sync_interval_seconds: Literal[0, 15, 30, 45, 60, 300, 900] | None = None
    grid_start_hour: int | None = Field(default=None, ge=0, le=23)
    ui_density: Literal["comfortable", "compact"] | None = None
    web_notifications_enabled: bool | None = None
    default_event_lead_minutes: int | None = Field(default=None, ge=0, le=1440)


SharePrivacy = Literal["full", "busy"]
ShareCalendarPrivacy = Literal["inherit", "full", "busy"]


class ShareFeedCalendarItem(BaseModel):
    calendar_id: str
    privacy: ShareCalendarPrivacy = "inherit"


class ShareFeedOut(BaseModel):
    id: int
    token: str
    name: str
    color_hex: str | None = None
    default_privacy: SharePrivacy = "full"
    calendars: list[ShareFeedCalendarItem] = Field(default_factory=list)
    enabled: bool = True
    created_at: str
    updated_at: str


class ShareFeedCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    color_hex: str | None = Field(default="#5B8DEF", pattern=r"^#[0-9A-Fa-f]{6}$")
    default_privacy: SharePrivacy = "full"
    calendars: list[ShareFeedCalendarItem] = Field(default_factory=list)
    enabled: bool = True


class ShareFeedUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    default_privacy: SharePrivacy | None = None
    calendars: list[ShareFeedCalendarItem] | None = None
    enabled: bool | None = None


class ExternalCalendarOut(BaseModel):
    id: int
    radicale_calendar_id: str
    name: str
    url: str
    color_hex: str
    refresh_minutes: int
    enabled: bool = True
    etag: str | None = None
    last_modified: str | None = None
    last_synced_at: str | None = None
    last_error: str | None = None
    events_count: int = 0
    created_at: str
    updated_at: str


class ExternalCalendarCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    url: str = Field(..., min_length=1, max_length=2048)
    color_hex: str = Field(default="#5B8DEF", pattern=r"^#[0-9A-Fa-f]{6}$")
    refresh_minutes: int = Field(default=60, ge=5, le=10080)
    enabled: bool = True


class ExternalCalendarUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    url: str | None = Field(default=None, min_length=1, max_length=2048)
    color_hex: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    refresh_minutes: int | None = Field(default=None, ge=5, le=10080)
    enabled: bool | None = None


class ExternalCalendarSyncResult(BaseModel):
    subscription: ExternalCalendarOut
    status: Literal["synced", "not_modified", "error"]
    added: int = 0
    updated: int = 0
    removed: int = 0
    error: str | None = None


class IcsImportRequest(BaseModel):
    calendar_id: str = Field(..., min_length=1)
    ics_text: str = Field(..., min_length=1)
    mode: Literal["upsert", "copy"] = "upsert"


class IcsImportResult(BaseModel):
    calendar_id: str
    mode: Literal["upsert", "copy"]
    imported: int = 0
    updated: int = 0
    skipped: int = 0
    errors: list[str] = Field(default_factory=list)
