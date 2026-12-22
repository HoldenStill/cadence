import type {
  BucketItem,
  CalendarEventItem,
  CalendarInfo,
  LabelItem,
  ProjectInfo,
  RecurrenceScope,
  ShareFeedCalendarItem,
  ShareFeedItem,
  SharePrivacy,
  SubtaskItem,
  TaskItem,
  UISettings,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const data = (await resp.json()) as { detail?: string; error?: string };
      message = data.detail || data.error || message;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(resp.status, message);
  }
  return (await resp.json()) as T;
}

export const api = {
  session: () => req<{ authenticated: boolean; auth_bypass: boolean }>("/api/auth/session"),
  login: (password: string) =>
    req<{ authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => req<{ authenticated: boolean }>("/api/auth/logout", { method: "POST" }),

  forceSync: () =>
    req<{
      calendars_refreshed: number;
      links_pruned: number;
      metadata_pruned: number;
      task_links_pruned: number;
      duration_ms: number;
    }>("/api/sync", { method: "POST" }),

  getSettings: () => req<UISettings>("/api/settings"),
  updateSettings: (updates: Partial<UISettings>) =>
    req<UISettings>("/api/settings", { method: "PATCH", body: JSON.stringify(updates) }),

  listCalendars: () => req<CalendarInfo[]>("/api/calendars"),
  createCalendar: (name: string, color_hex: string) =>
    req<CalendarInfo>("/api/calendars", {
      method: "POST",
      body: JSON.stringify({ name, color_hex }),
    }),
  updateCalendar: (id: string, payload: { name?: string; color_hex?: string }) =>
    req<CalendarInfo>(`/api/calendars/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteCalendar: (id: string) =>
    req<{ deleted: boolean; calendar_id: string }>(`/api/calendars/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listEvents: (start: string, end: string, calendarIds?: string[], cleanup = false) => {
    const params = new URLSearchParams({
      start,
      end,
      cleanup: cleanup ? "true" : "false",
    });
    if (calendarIds && calendarIds.length > 0) {
      params.set("calendar_ids", calendarIds.join(","));
    }
    return req<CalendarEventItem[]>(`/api/events?${params.toString()}`);
  },
  createEvent: (payload: {
    title: string;
    start_datetime: string;
    end_datetime: string;
    calendar_id?: string | null;
    all_day?: boolean;
    rrule?: string | null;
    timezone?: string | null;
    color_hex?: string | null;
    description?: string | null;
    location?: string | null;
  }) =>
    req<CalendarEventItem>("/api/events", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateEvent: (
    uid: string,
    payload: {
      calendar_id?: string | null;
      target_calendar_id?: string | null;
      scope?: RecurrenceScope;
      occurrence_start?: string | null;
      title?: string | null;
      start_datetime?: string | null;
      end_datetime?: string | null;
      all_day?: boolean | null;
      rrule?: string | null;
      color_hex?: string | null;
      description?: string | null;
      location?: string | null;
      notes_md?: string | null;
    },
  ) =>
    req<{ uid: string; calendar_id: string }>(`/api/events/${encodeURIComponent(uid)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  completeEvent: (uid: string, done: boolean) =>
    req<{ event_uid: string; updated_task_count: number }>(
      `/api/events/${encodeURIComponent(uid)}/complete?done=${done ? "true" : "false"}`,
      { method: "POST" },
    ),
  deleteEvent: (
    uid: string,
    opts: {
      calendar_id?: string;
      scope?: RecurrenceScope;
      occurrence_start?: string | null;
      delete_linked_tasks?: boolean;
    } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.calendar_id) params.set("calendar_id", opts.calendar_id);
    if (opts.scope) params.set("scope", opts.scope);
    if (opts.occurrence_start) params.set("occurrence_start", opts.occurrence_start);
    if (opts.delete_linked_tasks) params.set("delete_linked_tasks", "true");
    return req<{ deleted_resource: boolean; linked_tasks_deleted: number }>(
      `/api/events/${encodeURIComponent(uid)}?${params.toString()}`,
      { method: "DELETE" },
    );
  },

  // Projects & Buckets
  listProjects: (includeArchived = false) =>
    req<ProjectInfo[]>(`/api/projects?include_archived=${includeArchived ? "true" : "false"}`),
  createProject: (payload: { title: string; hex_color?: string | null; description?: string | null }) =>
    req<ProjectInfo>("/api/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateProject: (
    id: number,
    payload: { title?: string; hex_color?: string | null; description?: string | null; is_archived?: boolean; is_favorite?: boolean },
  ) =>
    req<ProjectInfo>(`/api/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProject: (id: number) =>
    req<{ deleted: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  listProjectBuckets: (projectId: number) =>
    req<BucketItem[]>(`/api/projects/${projectId}/buckets`),
  getKanbanMap: (projectId: number) =>
    req<Record<string, number[]>>(`/api/projects/${projectId}/kanban-map`),
  createProjectBucket: (projectId: number, title: string) =>
    req<BucketItem>(`/api/projects/${projectId}/buckets`, {
      method: "POST",
      body: JSON.stringify({ title }),
    }),

  // Labels
  listLabels: () => req<LabelItem[]>("/api/labels"),
  createLabel: (title: string, hex_color: string) =>
    req<LabelItem>("/api/labels", {
      method: "POST",
      body: JSON.stringify({ title, hex_color }),
    }),
  deleteLabel: (id: number) => req<{ deleted: boolean }>(`/api/labels/${id}`, { method: "DELETE" }),
  attachLabel: (taskId: number, labelId: number) =>
    req<{ attached: boolean }>(`/api/tasks/${taskId}/labels/${labelId}`, { method: "POST" }),
  detachLabel: (taskId: number, labelId: number) =>
    req<{ detached: boolean }>(`/api/tasks/${taskId}/labels/${labelId}`, { method: "DELETE" }),

  // Tasks & Subtasks
  listTasks: (projectId?: number | null, includeDone = false) => {
    const params = new URLSearchParams({ include_done: includeDone ? "true" : "false" });
    if (projectId !== null && projectId !== undefined) {
      params.set("project_id", String(projectId));
    }
    return req<TaskItem[]>(`/api/tasks?${params.toString()}`);
  },
  createTask: (payload: {
    title: string;
    project_id?: number | null;
    description?: string | null;
    due_date?: string | null;
    hex_color?: string | null;
    priority?: number | null;
    is_favorite?: boolean;
    repeat_after?: number;
    repeat_mode?: number;
    estimate_minutes?: number | null;
    label_ids?: number[];
  }) =>
    req<TaskItem>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTask: (
    id: number,
    payload: {
      title?: string;
      description?: string;
      due_date?: string;
      hex_color?: string;
      priority?: number;
      done?: boolean;
      project_id?: number;
      is_favorite?: boolean;
      repeat_after?: number;
      repeat_mode?: number;
      bucket_id?: number;
      estimate_minutes?: number;
    },
  ) =>
    req<TaskItem>(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  completeTask: (id: number, done: boolean) =>
    req<TaskItem>(`/api/tasks/${id}/complete?done=${done ? "true" : "false"}`, {
      method: "POST",
    }),
  createSubtask: (parentTaskId: number, title: string) =>
    req<SubtaskItem>(`/api/tasks/${parentTaskId}/subtasks`, {
      method: "POST",
      body: JSON.stringify({ title }),
    }),
  deleteTask: (id: number, deleteLinkedEvents = false) =>
    req<{ deleted: boolean; linked_events_deleted: number }>(
      `/api/tasks/${id}?delete_linked_events=${deleteLinkedEvents ? "true" : "false"}`,
      { method: "DELETE" },
    ),

  scheduleTask: (payload: {
    task_id: number;
    start_datetime: string;
    duration_minutes?: number;
    calendar_id?: string | null;
    color_hex?: string | null;
  }) =>
    req<{ event: CalendarEventItem; task: TaskItem; link: { id: number } }>(
      "/api/schedule-task",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  unlink: (linkId: number) =>
    req<{ deleted: boolean }>(`/api/links/${linkId}`, { method: "DELETE" }),
  linkTaskToEvent: (taskId: number, eventUid: string, calendarId?: string) =>
    req<{ id: number }>("/api/links", {
      method: "POST",
      body: JSON.stringify({
        task_id: taskId,
        event_uid: eventUid,
        calendar_id: calendarId,
        link_type: "time_block",
      }),
    }),

  // Dynamic read-only share feeds
  listShares: () => req<ShareFeedItem[]>("/api/shares"),
  createShare: (payload: {
    name: string;
    color_hex: string;
    default_privacy: SharePrivacy;
    calendars: ShareFeedCalendarItem[];
  }) =>
    req<ShareFeedItem>("/api/shares", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateShare: (
    id: number,
    payload: {
      name?: string;
      color_hex?: string;
      default_privacy?: SharePrivacy;
      calendars?: ShareFeedCalendarItem[];
      enabled?: boolean;
    },
  ) =>
    req<ShareFeedItem>(`/api/shares/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  regenerateShare: (id: number) =>
    req<ShareFeedItem>(`/api/shares/${id}/regenerate`, { method: "POST" }),
  deleteShare: (id: number) =>
    req<{ deleted: boolean }>(`/api/shares/${id}`, { method: "DELETE" }),
};
