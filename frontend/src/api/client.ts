import { desktop, isTauriRuntime } from "../desktop/bridge";
import type {
  BucketItem,
  CalendarEventItem,
  CalendarInfo,
  ExternalCalendarItem,
  ExternalCalendarSyncResult,
  IcsImportResult,
  LabelItem,
  ProjectInfo,
  RecurrenceScope,
  ShareFeedCalendarItem,
  ShareFeedItem,
  SharePrivacy,
  SubtaskItem,
  TaskItem,
  TaskReminder,
  UISettings,
} from "../types";

export class ApiError extends Error {
  status: number;
  offline?: boolean;
  constructor(status: number, message: string, offline = false) {
    super(message);
    this.status = status;
    this.offline = offline;
  }
}

let tempCounter = 1;
function nextTempIntId(): number {
  return -(Math.floor(Date.now() / 1000) % 10000000) * 100 - tempCounter++;
}

function nextTempUid(prefix = "offline"): string {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  return `${prefix}-${rand}`;
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (isTauriRuntime()) {
    const method = (init.method || "GET").toUpperCase();
    let parsedBody: unknown = undefined;
    if (typeof init.body === "string") {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    const resp = await desktop.proxyRequest(method, path, parsedBody);
    if (resp.offline) {
      throw new ApiError(0, resp.error || "Server unreachable (offline)", true);
    }
    if (!resp.ok) {
      throw new ApiError(resp.status, resp.error || `Request failed (${resp.status})`);
    }
    return resp.body as T;
  }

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

async function cachedRead<T>(
  path: string,
  cacheKey: string,
  fallback: T,
): Promise<T> {
  if (!isTauriRuntime()) return req<T>(path);
  try {
    const data = await req<T>(path);
    void desktop.cacheSetKv(cacheKey, data);
    return data;
  } catch (err) {
    if (err instanceof ApiError && err.offline) {
      const cached = await desktop.cacheGetKv<T>(cacheKey);
      if (cached !== null) return cached;
      return fallback;
    }
    throw err;
  }
}

async function offlineWrite<T>(opts: {
  method: string;
  path: string;
  body?: unknown;
  opType: string;
  entityTempId?: string | null;
  entityType?: string | null;
  onOnline?: (serverData: T) => Promise<void> | void;
  onOffline: () => Promise<T> | T;
}): Promise<T> {
  if (!isTauriRuntime()) {
    return req<T>(opts.path, {
      method: opts.method,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  }
  try {
    const res = await req<T>(opts.path, {
      method: opts.method,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (opts.onOnline) await opts.onOnline(res);
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.offline) {
      const optimistic = await opts.onOffline();
      await desktop.enqueueOutbox({
        method: opts.method,
        path: opts.path,
        body: opts.body,
        op_type: opts.opType,
        entity_temp_id: opts.entityTempId ?? null,
        entity_type: opts.entityType ?? null,
      });
      return optimistic;
    }
    throw err;
  }
}

export const api = {
  session: () =>
    req<{
      authenticated: boolean;
      auth_bypass: boolean;
      password_source?: "custom" | "env";
    }>("/api/auth/session"),
  login: (password: string) =>
    req<{ authenticated: boolean; password_source?: "custom" | "env" }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  changePassword: (current_password: string, new_password: string) =>
    req<{ changed: boolean; password_source: "custom" }>("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password, new_password }),
    }),
  resetPasswordOverride: (current_password: string) =>
    req<{ reset: boolean; password_source: "env" }>("/api/auth/password-override", {
      method: "DELETE",
      body: JSON.stringify({ current_password }),
    }),
  logout: () => req<{ authenticated: boolean }>("/api/auth/logout", { method: "POST" }),
  getVersion: () => req<{ version: string }>("/api/version"),
  exportBackupUrl: "/api/export/backup",
  exportCalendarIcsUrl: (calendarId: string) =>
    `/api/export/calendar/${encodeURIComponent(calendarId)}.ics`,

  forceSync: () =>
    req<{
      calendars_refreshed: number;
      links_pruned: number;
      metadata_pruned: number;
      task_links_pruned: number;
      duration_ms: number;
    }>("/api/sync", { method: "POST" }),

  getSettings: () =>
    cachedRead<UISettings>("/api/settings", "settings", {} as UISettings),
  updateSettings: (updates: Partial<UISettings>) =>
    offlineWrite<UISettings>({
      method: "PATCH",
      path: "/api/settings",
      body: updates,
      opType: "update_settings",
      onOnline: (saved) => desktop.cacheSetKv("settings", saved),
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<UISettings>("settings")) || ({} as UISettings);
        const next = { ...cur, ...updates };
        await desktop.cacheSetKv("settings", next);
        return next;
      },
    }),

  listCalendars: () =>
    cachedRead<CalendarInfo[]>("/api/calendars", "calendars", []),
  createCalendar: (name: string, color_hex: string) => {
    const tempId = nextTempUid("offline-cal");
    return offlineWrite<CalendarInfo>({
      method: "POST",
      path: "/api/calendars",
      body: { name, color_hex },
      opType: "create_calendar",
      entityTempId: tempId,
      entityType: "calendar",
      onOnline: async (cal) => {
        const cur = (await desktop.cacheGetKv<CalendarInfo[]>("calendars")) || [];
        await desktop.cacheSetKv("calendars", [...cur, cal]);
      },
      onOffline: async () => {
        const optimistic: CalendarInfo = {
          id: tempId,
          url: tempId,
          name,
          color_hex,
          read_only: false,
          ctag: null,
        };
        const cur = (await desktop.cacheGetKv<CalendarInfo[]>("calendars")) || [];
        await desktop.cacheSetKv("calendars", [...cur, optimistic]);
        return optimistic;
      },
    });
  },
  updateCalendar: (id: string, payload: { name?: string; color_hex?: string }) =>
    offlineWrite<CalendarInfo>({
      method: "PATCH",
      path: `/api/calendars/${encodeURIComponent(id)}`,
      body: payload,
      opType: "update_calendar",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<CalendarInfo[]>("calendars")) || [];
        let updated: CalendarInfo = { id, url: id, name: payload.name || id, color_hex: payload.color_hex ?? null, read_only: false, ctag: null };
        const next = cur.map((c) => {
          if (c.id === id) {
            updated = { ...c, ...payload };
            return updated;
          }
          return c;
        });
        await desktop.cacheSetKv("calendars", next);
        return updated;
      },
    }),
  deleteCalendar: (id: string) =>
    offlineWrite<{ deleted: boolean; calendar_id: string }>({
      method: "DELETE",
      path: `/api/calendars/${encodeURIComponent(id)}`,
      opType: "delete_calendar",
      entityTempId: id.startsWith("offline-") ? id : null,
      entityType: "calendar",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<CalendarInfo[]>("calendars")) || [];
        await desktop.cacheSetKv("calendars", cur.filter((c) => c.id !== id));
        return { deleted: true, calendar_id: id };
      },
    }),

  listEvents: async (start: string, end: string, calendarIds?: string[], cleanup = false) => {
    const params = new URLSearchParams({
      start,
      end,
      cleanup: cleanup ? "true" : "false",
    });
    if (calendarIds && calendarIds.length > 0) {
      params.set("calendar_ids", calendarIds.join(","));
    }
    const path = `/api/events?${params.toString()}`;
    if (!isTauriRuntime()) return req<CalendarEventItem[]>(path);
    try {
      const data = await req<CalendarEventItem[]>(path);
      void desktop.cacheUpsertEventsServer(data);
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.offline) {
        const cached = await desktop.cacheListEvents<CalendarEventItem>();
        const rangeStartMs = Date.parse(start);
        const rangeEndMs = Date.parse(end);
        return cached.filter((ev) => {
          if (calendarIds && calendarIds.length > 0 && !calendarIds.includes(ev.calendar_id)) {
            return false;
          }
          const evStartMs = Date.parse(ev.start);
          const evEndMs = Date.parse(ev.end);
          if (
            !Number.isNaN(rangeStartMs) &&
            !Number.isNaN(rangeEndMs) &&
            !Number.isNaN(evStartMs) &&
            !Number.isNaN(evEndMs)
          ) {
            return evEndMs >= rangeStartMs && evStartMs <= rangeEndMs;
          }
          return ev.end >= start && ev.start <= end;
        });
      }
      throw err;
    }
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
    notes_md?: string | null;
    reminder_minutes?: number[];
  }) => {
    const tempUid = nextTempUid("offline-ev");
    return offlineWrite<CalendarEventItem>({
      method: "POST",
      path: "/api/events",
      body: payload,
      opType: "create_event",
      entityTempId: tempUid,
      entityType: "event",
      onOnline: (ev) => desktop.cacheUpsertEvent(ev, false),
      onOffline: async () => {
        const optimistic: CalendarEventItem = {
          uid: tempUid,
          calendar_id: payload.calendar_id || "primary",
          title: payload.title,
          start: payload.start_datetime,
          end: payload.end_datetime,
          all_day: Boolean(payload.all_day),
          timezone: payload.timezone ?? null,
          description: payload.description ?? null,
          location: payload.location ?? null,
          rrule: payload.rrule ?? null,
          is_recurring: Boolean(payload.rrule),
          occurrence_start: null,
          is_exception: false,
          color_hex: payload.color_hex ?? null,
          icon: null,
          notes_md: payload.notes_md ?? null,
          reminder_minutes: payload.reminder_minutes ?? [],
          linked_tasks: [],
          completion_state: "none",
          linked_done_count: 0,
          linked_total_count: 0,
        };
        await desktop.cacheUpsertEvent(optimistic, true);
        return optimistic;
      },
    });
  },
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
      reminder_minutes?: number[];
    },
  ) =>
    offlineWrite<{ uid: string; calendar_id: string }>({
      method: "PATCH",
      path: `/api/events/${encodeURIComponent(uid)}`,
      body: payload,
      opType: "update_event",
      onOffline: async () => {
        const events = await desktop.cacheListEvents<CalendarEventItem>();
        const existing = events.find((e) => e.uid === uid);
        const nextCal = payload.target_calendar_id || payload.calendar_id || existing?.calendar_id || "";
        if (existing) {
          await desktop.cacheUpsertEvent(
            {
              ...existing,
              calendar_id: nextCal,
              title: payload.title ?? existing.title,
              start: payload.start_datetime ?? existing.start,
              end: payload.end_datetime ?? existing.end,
              all_day: payload.all_day ?? existing.all_day,
              rrule: payload.rrule !== undefined ? payload.rrule : existing.rrule,
              color_hex: payload.color_hex !== undefined ? payload.color_hex : existing.color_hex,
              description: payload.description !== undefined ? payload.description : existing.description,
              location: payload.location !== undefined ? payload.location : existing.location,
              notes_md: payload.notes_md !== undefined ? payload.notes_md : existing.notes_md,
              reminder_minutes:
                payload.reminder_minutes !== undefined
                  ? payload.reminder_minutes
                  : existing.reminder_minutes,
            },
            uid.startsWith("offline-"),
          );
        }
        return { uid, calendar_id: nextCal };
      },
    }),
  completeEvent: (uid: string, done: boolean) =>
    offlineWrite<{ event_uid: string; updated_task_count: number }>({
      method: "POST",
      path: `/api/events/${encodeURIComponent(uid)}/complete?done=${done ? "true" : "false"}`,
      opType: "complete_event",
      onOffline: async () => {
        const events = await desktop.cacheListEvents<CalendarEventItem>();
        const existing = events.find((e) => e.uid === uid);
        if (existing) {
          const linked_tasks = existing.linked_tasks.map((lt) => ({ ...lt, done }));
          await desktop.cacheUpsertEvent(
            {
              ...existing,
              linked_tasks,
              linked_done_count: done ? linked_tasks.length : 0,
              completion_state: linked_tasks.length === 0 ? "none" : done ? "all_done" : "open",
            },
            uid.startsWith("offline-"),
          );
          return { event_uid: uid, updated_task_count: linked_tasks.length };
        }
        return { event_uid: uid, updated_task_count: 0 };
      },
    }),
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
    return offlineWrite<{ deleted_resource: boolean; linked_tasks_deleted: number }>({
      method: "DELETE",
      path: `/api/events/${encodeURIComponent(uid)}?${params.toString()}`,
      opType: "delete_event",
      entityTempId: uid.startsWith("offline-") ? uid : null,
      entityType: "event",
      onOnline: () => desktop.cacheDeleteEvent(uid),
      onOffline: async () => {
        await desktop.cacheDeleteEvent(uid);
        return { deleted_resource: true, linked_tasks_deleted: 0 };
      },
    });
  },

  // Projects & Buckets
  listProjects: (includeArchived = false) =>
    cachedRead<ProjectInfo[]>(
      `/api/projects?include_archived=${includeArchived ? "true" : "false"}`,
      includeArchived ? "projects_all" : "projects",
      [],
    ),
  createProject: (payload: { title: string; hex_color?: string | null; description?: string | null }) => {
    const tempId = nextTempIntId();
    return offlineWrite<ProjectInfo>({
      method: "POST",
      path: "/api/projects",
      body: payload,
      opType: "create_project",
      entityTempId: String(tempId),
      entityType: "project",
      onOnline: async (proj) => {
        const cur = (await desktop.cacheGetKv<ProjectInfo[]>("projects")) || [];
        await desktop.cacheSetKv("projects", [...cur, proj]);
      },
      onOffline: async () => {
        const proj: ProjectInfo = {
          id: tempId,
          title: payload.title,
          hex_color: payload.hex_color ?? null,
          description: payload.description ?? null,
          is_archived: false,
          is_favorite: false,
          kanban_view_id: null,
        };
        const cur = (await desktop.cacheGetKv<ProjectInfo[]>("projects")) || [];
        await desktop.cacheSetKv("projects", [...cur, proj]);
        return proj;
      },
    });
  },
  updateProject: (
    id: number,
    payload: { title?: string; hex_color?: string | null; description?: string | null; is_archived?: boolean; is_favorite?: boolean },
  ) =>
    offlineWrite<ProjectInfo>({
      method: "PATCH",
      path: `/api/projects/${id}`,
      body: payload,
      opType: "update_project",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<ProjectInfo[]>("projects")) || [];
        let updated: ProjectInfo = { id, title: payload.title || "", hex_color: null, description: null, is_archived: false, is_favorite: false, kanban_view_id: null };
        const next = cur.map((p) => {
          if (p.id === id) {
            updated = { ...p, ...payload };
            return updated;
          }
          return p;
        });
        await desktop.cacheSetKv("projects", next);
        return updated;
      },
    }),
  deleteProject: (id: number) =>
    offlineWrite<{ deleted: boolean }>({
      method: "DELETE",
      path: `/api/projects/${id}`,
      opType: "delete_project",
      entityTempId: id < 0 ? String(id) : null,
      entityType: "project",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<ProjectInfo[]>("projects")) || [];
        await desktop.cacheSetKv("projects", cur.filter((p) => p.id !== id));
        return { deleted: true };
      },
    }),
  listProjectBuckets: (projectId: number) =>
    cachedRead<BucketItem[]>(
      `/api/projects/${projectId}/buckets`,
      `buckets:${projectId}`,
      [],
    ),
  getKanbanMap: (projectId: number) =>
    cachedRead<Record<string, number[]>>(
      `/api/projects/${projectId}/kanban-map`,
      `kanban:${projectId}`,
      {},
    ),
  createProjectBucket: (projectId: number, title: string) => {
    const tempId = nextTempIntId();
    return offlineWrite<BucketItem>({
      method: "POST",
      path: `/api/projects/${projectId}/buckets`,
      body: { title },
      opType: "create_bucket",
      entityTempId: String(tempId),
      entityType: "bucket",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<BucketItem[]>(`buckets:${projectId}`)) || [];
        const b: BucketItem = { id: tempId, title, position: cur.length, project_view_id: 0, is_done_bucket: false };
        await desktop.cacheSetKv(`buckets:${projectId}`, [...cur, b]);
        return b;
      },
    });
  },
  updateProjectBucket: (
    projectId: number,
    bucketId: number,
    payload: { title?: string; position?: number },
  ) =>
    req<BucketItem>(`/api/projects/${projectId}/buckets/${bucketId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProjectBucket: (projectId: number, bucketId: number) =>
    req<{ deleted: boolean; bucket_id: number }>(
      `/api/projects/${projectId}/buckets/${bucketId}`,
      { method: "DELETE" },
    ),
  reorderBucketTasks: (projectId: number, bucketId: number, taskIds: number[]) =>
    req<Record<string, number[]>>(
      `/api/projects/${projectId}/buckets/${bucketId}/reorder`,
      { method: "POST", body: JSON.stringify({ task_ids: taskIds }) },
    ),
  findFreeSlots: (opts: {
    date: string;
    duration_minutes: number;
    working_hours_start: string;
    working_hours_end: string;
  }) => {
    const params = new URLSearchParams({
      date: opts.date,
      duration_minutes: String(opts.duration_minutes),
      working_hours_start: opts.working_hours_start,
      working_hours_end: opts.working_hours_end,
    });
    return req<{ start: string; end: string; duration_minutes: number }[]>(
      `/api/events/free-slots?${params.toString()}`,
    );
  },

  // Labels
  listLabels: () => cachedRead<LabelItem[]>("/api/labels", "labels", []),
  createLabel: (title: string, hex_color: string) => {
    const tempId = nextTempIntId();
    return offlineWrite<LabelItem>({
      method: "POST",
      path: "/api/labels",
      body: { title, hex_color },
      opType: "create_label",
      entityTempId: String(tempId),
      entityType: "label",
      onOffline: async () => {
        const lbl: LabelItem = { id: tempId, title, hex_color };
        const cur = (await desktop.cacheGetKv<LabelItem[]>("labels")) || [];
        await desktop.cacheSetKv("labels", [...cur, lbl]);
        return lbl;
      },
    });
  },
  deleteLabel: (id: number) =>
    offlineWrite<{ deleted: boolean }>({
      method: "DELETE",
      path: `/api/labels/${id}`,
      opType: "delete_label",
      entityTempId: id < 0 ? String(id) : null,
      entityType: "label",
      onOffline: async () => {
        const cur = (await desktop.cacheGetKv<LabelItem[]>("labels")) || [];
        await desktop.cacheSetKv("labels", cur.filter((l) => l.id !== id));
        return { deleted: true };
      },
    }),
  attachLabel: (taskId: number, labelId: number) =>
    offlineWrite<{ attached: boolean }>({
      method: "POST",
      path: `/api/tasks/${taskId}/labels/${labelId}`,
      opType: "attach_label",
      onOffline: () => ({ attached: true }),
    }),
  detachLabel: (taskId: number, labelId: number) =>
    offlineWrite<{ detached: boolean }>({
      method: "DELETE",
      path: `/api/tasks/${taskId}/labels/${labelId}`,
      opType: "detach_label",
      onOffline: () => ({ detached: true }),
    }),

  // Tasks & Subtasks
  listTasks: async (projectId?: number | null, includeDone = false) => {
    const params = new URLSearchParams({ include_done: includeDone ? "true" : "false" });
    if (projectId !== null && projectId !== undefined) {
      params.set("project_id", String(projectId));
    }
    const path = `/api/tasks?${params.toString()}`;
    if (!isTauriRuntime()) return req<TaskItem[]>(path);
    try {
      const data = await req<TaskItem[]>(path);
      if ((projectId === null || projectId === undefined) && includeDone) {
        void desktop.cacheReplaceTasks(data);
      }
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.offline) {
        const cached = await desktop.cacheListTasks<TaskItem>();
        return cached.filter((t) => {
          if (!includeDone && t.done) return false;
          if (projectId !== null && projectId !== undefined && t.project_id !== projectId) return false;
          return true;
        });
      }
      throw err;
    }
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
    reminders?: TaskReminder[];
  }) => {
    const tempId = nextTempIntId();
    return offlineWrite<TaskItem>({
      method: "POST",
      path: "/api/tasks",
      body: payload,
      opType: "create_task",
      entityTempId: String(tempId),
      entityType: "task",
      onOnline: (t) => desktop.cacheUpsertTask(t.id, t, false),
      onOffline: async () => {
        const optimistic: TaskItem = {
          id: tempId,
          title: payload.title,
          description: payload.description ?? null,
          done: false,
          project_id: payload.project_id ?? 1,
          priority: payload.priority ?? 0,
          due_date: payload.due_date ?? null,
          hex_color: payload.hex_color ?? null,
          is_favorite: Boolean(payload.is_favorite),
          repeat_after: payload.repeat_after ?? 0,
          repeat_mode: payload.repeat_mode ?? 0,
          bucket_id: 0,
          estimate_minutes: payload.estimate_minutes ?? null,
          parent_task_id: null,
          parent_task_title: null,
          created: new Date().toISOString(),
          labels: [],
          label_items: [],
          subtasks: [],
          reminders: payload.reminders ?? [],
          linked_events: [],
        };
        await desktop.cacheUpsertTask(tempId, optimistic, true);
        return optimistic;
      },
    });
  },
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
      reminders?: TaskReminder[];
      cascade_subtasks_project?: boolean;
    },
  ) =>
    offlineWrite<TaskItem>({
      method: "PATCH",
      path: `/api/tasks/${id}`,
      body: payload,
      opType: "update_task",
      onOnline: (t) => desktop.cacheUpsertTask(t.id, t, false),
      onOffline: async () => {
        const all = await desktop.cacheListTasks<TaskItem>();
        const existing = all.find((t) => t.id === id);
        const updated: TaskItem = {
          ...(existing || {
            id,
            title: "",
            description: null,
            done: false,
            project_id: 1,
            priority: 0,
            due_date: null,
            hex_color: null,
            is_favorite: false,
            repeat_after: 0,
            repeat_mode: 0,
            bucket_id: 0,
            estimate_minutes: null,
            parent_task_id: null,
            parent_task_title: null,
            created: null,
            labels: [],
            label_items: [],
            subtasks: [],
            linked_events: [],
          }),
          ...payload,
        };
        await desktop.cacheUpsertTask(id, updated, id < 0);
        return updated;
      },
    }),
  completeTask: (id: number, done: boolean) =>
    offlineWrite<TaskItem>({
      method: "POST",
      path: `/api/tasks/${id}/complete?done=${done ? "true" : "false"}`,
      opType: "complete_task",
      onOnline: (t) => desktop.cacheUpsertTask(t.id, t, false),
      onOffline: async () => {
        const all = await desktop.cacheListTasks<TaskItem>();
        const existing = all.find((t) => t.id === id);
        const updated: TaskItem = {
          ...(existing || ({ id, title: "", done, project_id: 1, priority: 0, description: null, due_date: null, hex_color: null, is_favorite: false, repeat_after: 0, repeat_mode: 0, bucket_id: 0, estimate_minutes: null, parent_task_id: null, parent_task_title: null, created: null, labels: [], label_items: [], subtasks: [], linked_events: [] } as TaskItem)),
          done,
        };
        await desktop.cacheUpsertTask(id, updated, id < 0);
        return updated;
      },
    }),
  createSubtask: (
    parentTaskId: number,
    title: string,
    overrides?: { project_id?: number; hex_color?: string; due_date?: string },
  ) => {
    const tempId = nextTempIntId();
    return offlineWrite<SubtaskItem>({
      method: "POST",
      path: `/api/tasks/${parentTaskId}/subtasks`,
      body: { title, ...(overrides || {}) },
      opType: "create_subtask",
      entityTempId: String(tempId),
      entityType: "task",
      onOffline: async () => {
        const all = await desktop.cacheListTasks<TaskItem>();
        const parent = all.find((t) => t.id === parentTaskId);
        const sub: SubtaskItem = {
          id: tempId,
          title,
          done: false,
          project_id: overrides?.project_id ?? parent?.project_id ?? 1,
        };
        if (parent) {
          await desktop.cacheUpsertTask(
            parentTaskId,
            { ...parent, subtasks: [...parent.subtasks, sub] },
            parentTaskId < 0,
          );
        }
        return sub;
      },
    });
  },
  setTaskParent: (taskId: number, parentTaskId: number | null) =>
    offlineWrite<TaskItem>({
      method: "PUT",
      path: `/api/tasks/${taskId}/parent`,
      body: { parent_task_id: parentTaskId },
      opType: "set_task_parent",
      onOnline: (t) => desktop.cacheUpsertTask(t.id, t, false),
      onOffline: async () => {
        const all = await desktop.cacheListTasks<TaskItem>();
        const child = all.find((t) => t.id === taskId);
        const oldParentId = child?.parent_task_id ?? null;
        const newParent = parentTaskId !== null ? all.find((t) => t.id === parentTaskId) : undefined;
        const updatedChild: TaskItem = {
          ...(child || {
            id: taskId,
            title: "",
            description: null,
            done: false,
            project_id: 1,
            priority: 0,
            due_date: null,
            hex_color: null,
            is_favorite: false,
            repeat_after: 0,
            repeat_mode: 0,
            bucket_id: 0,
            estimate_minutes: null,
            parent_task_id: null,
            parent_task_title: null,
            created: null,
            labels: [],
            label_items: [],
            subtasks: [],
            linked_events: [],
          }),
          parent_task_id: parentTaskId,
          parent_task_title: newParent ? newParent.title : null,
        };
        await desktop.cacheUpsertTask(taskId, updatedChild, taskId < 0);
        if (oldParentId !== null && oldParentId !== parentTaskId) {
          const oldParent = all.find((t) => t.id === oldParentId);
          if (oldParent) {
            await desktop.cacheUpsertTask(
              oldParentId,
              { ...oldParent, subtasks: oldParent.subtasks.filter((s) => s.id !== taskId) },
              oldParentId < 0,
            );
          }
        }
        if (newParent && newParent.id !== oldParentId && !newParent.subtasks.some((s) => s.id === taskId)) {
          await desktop.cacheUpsertTask(
            newParent.id,
            {
              ...newParent,
              subtasks: [
                ...newParent.subtasks,
                {
                  id: updatedChild.id,
                  title: updatedChild.title,
                  done: updatedChild.done,
                  project_id: updatedChild.project_id,
                },
              ],
            },
            newParent.id < 0,
          );
        }
        return updatedChild;
      },
    }),
  deleteTask: (id: number, deleteLinkedEvents = false) =>
    offlineWrite<{ deleted: boolean; linked_events_deleted: number }>({
      method: "DELETE",
      path: `/api/tasks/${id}?delete_linked_events=${deleteLinkedEvents ? "true" : "false"}`,
      opType: "delete_task",
      entityTempId: id < 0 ? String(id) : null,
      entityType: "task",
      onOnline: () => desktop.cacheDeleteTask(id),
      onOffline: async () => {
        await desktop.cacheDeleteTask(id);
        return { deleted: true, linked_events_deleted: 0 };
      },
    }),

  scheduleTask: (payload: {
    task_id: number;
    start_datetime: string;
    duration_minutes?: number;
    calendar_id?: string | null;
    color_hex?: string | null;
  }) => {
    const tempUid = nextTempUid("offline-ev");
    return offlineWrite<{ event: CalendarEventItem; task: TaskItem; link: { id: number } }>({
      method: "POST",
      path: "/api/schedule-task",
      body: payload,
      opType: "schedule_task",
      entityTempId: tempUid,
      entityType: "schedule_task",
      onOnline: async (res) => {
        await desktop.cacheUpsertEvent(res.event, false);
        await desktop.cacheUpsertTask(res.task.id, res.task, false);
      },
      onOffline: async () => {
        const all = await desktop.cacheListTasks<TaskItem>();
        const task = all.find((t) => t.id === payload.task_id) || ({
          id: payload.task_id,
          title: "Scheduled Task",
          description: null,
          done: false,
          project_id: 1,
          priority: 0,
          due_date: null,
          hex_color: null,
          is_favorite: false,
          repeat_after: 0,
          repeat_mode: 0,
          bucket_id: 0,
          estimate_minutes: null,
          parent_task_id: null,
          parent_task_title: null,
          created: null,
          labels: [],
          label_items: [],
          subtasks: [],
          reminders: [],
          linked_events: [],
        } as TaskItem);
        const start = new Date(payload.start_datetime);
        const end = new Date(start.getTime() + (payload.duration_minutes || 60) * 60000);
        const linkId = nextTempIntId();
        const event: CalendarEventItem = {
          uid: tempUid,
          calendar_id: payload.calendar_id || "primary",
          title: task.title,
          start: start.toISOString(),
          end: end.toISOString(),
          all_day: false,
          timezone: null,
          description: null,
          location: null,
          rrule: null,
          is_recurring: false,
          occurrence_start: null,
          is_exception: false,
          color_hex: payload.color_hex ?? null,
          icon: null,
          notes_md: null,
          linked_tasks: [
            {
              link_id: linkId,
              task_id: task.id,
              title: task.title,
              done: task.done,
              project_id: task.project_id,
              link_type: "time_block",
            },
          ],
          completion_state: task.done ? "all_done" : "open",
          linked_done_count: task.done ? 1 : 0,
          linked_total_count: 1,
        };
        const nextTask: TaskItem = {
          ...task,
          linked_events: [
            ...task.linked_events,
            {
              link_id: linkId,
              event_uid: tempUid,
              calendar_id: event.calendar_id,
              title: event.title,
              start: event.start,
              end: event.end,
              link_type: "time_block",
            },
          ],
        };
        await desktop.cacheUpsertEvent(event, true);
        await desktop.cacheUpsertTask(task.id, nextTask, task.id < 0);
        return { event, task: nextTask, link: { id: linkId } };
      },
    });
  },
  unlink: (linkId: number) =>
    offlineWrite<{ deleted: boolean }>({
      method: "DELETE",
      path: `/api/links/${linkId}`,
      opType: "unlink",
      onOffline: () => ({ deleted: true }),
    }),
  linkTaskToEvent: (taskId: number, eventUid: string, calendarId?: string) =>
    offlineWrite<{ id: number }>({
      method: "POST",
      path: "/api/links",
      body: {
        task_id: taskId,
        event_uid: eventUid,
        calendar_id: calendarId,
        link_type: "time_block",
      },
      opType: "link_task_to_event",
      onOffline: () => ({ id: nextTempIntId() }),
    }),

  // Dynamic read-only share feeds
  listShares: () => cachedRead<ShareFeedItem[]>("/api/shares", "shares", []),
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

  // External .ics subscriptions (mirrored to Radicale ext-<slug>) & one-time import
  listExternalCalendars: () =>
    req<ExternalCalendarItem[]>("/api/external-calendars"),
  createExternalCalendar: (payload: {
    name: string;
    url: string;
    color_hex: string;
    refresh_minutes: number;
    enabled?: boolean;
  }) =>
    req<ExternalCalendarSyncResult>("/api/external-calendars", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateExternalCalendar: (
    id: number,
    payload: {
      name?: string;
      url?: string;
      color_hex?: string;
      refresh_minutes?: number;
      enabled?: boolean;
    },
  ) =>
    req<ExternalCalendarItem>(`/api/external-calendars/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  syncExternalCalendar: (id: number) =>
    req<ExternalCalendarSyncResult>(`/api/external-calendars/${id}/sync`, {
      method: "POST",
    }),
  deleteExternalCalendar: (id: number) =>
    req<{ deleted: boolean; id: number }>(`/api/external-calendars/${id}`, {
      method: "DELETE",
    }),
  importIcsEvents: (payload: {
    calendar_id: string;
    ics_text: string;
    mode: "upsert" | "copy";
  }) =>
    req<IcsImportResult>("/api/events/import-ics", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
