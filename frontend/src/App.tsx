import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type FullCalendar from "@fullcalendar/react";
import { api } from "./api/client";
import { AppRail } from "./components/AppRail";
import { CalendarView } from "./components/CalendarView";
import { CommandPalette } from "./components/CommandPalette";
import { ContextMenu } from "./components/ContextMenu";
import { DeleteLinkedDialog } from "./components/DeleteLinkedDialog";
import { InspectorDrawer, type DrawerSelection } from "./components/InspectorDrawer";
import { LoginScreen } from "./components/LoginScreen";
import { ScopeDialog } from "./components/ScopeDialog";
import { SettingsModal } from "./components/SettingsModal";
import { ShareFeedsModal } from "./components/ShareFeedsModal";
import { TaskSidebar } from "./components/TaskSidebar";
import { TasksView, type TasksNavState } from "./components/TasksView";
import { TopBar } from "./components/TopBar";
import type {
  AppMode,
  CalendarEventItem,
  CalendarInfo,
  CalendarViewMode,
  LabelItem,
  ProjectInfo,
  RecurrenceScope,
  SmartListKey,
  TaskItem,
  TasksLayoutMode,
  UISettings,
} from "./types";

const DEFAULT_SETTINGS: UISettings = {
  theme: "dark",
  timezone: "America/Chicago",
  clock_format: "12h",
  week_start: 0,
  task_view_mode: "tree",
  hidden_calendars: [],
};

const NAV_STORAGE_KEY = "cadence_ui_state";

interface PersistedUIState {
  mode: AppMode;
  view: CalendarViewMode;
  tasksLayout: TasksLayoutMode;
  tasksNav: TasksNavState;
}

function loadInitialUIState(): PersistedUIState {
  const fallback: PersistedUIState = {
    mode: "calendar",
    view: "timeGridWeek",
    tasksLayout: "list",
    tasksNav: { kind: "smart", key: "all" },
  };
  try {
    const rawHash = window.location.hash.replace(/^#/, "");
    if (rawHash.startsWith("tasks")) {
      const parts = rawHash.split("/");
      const layout: TasksLayoutMode = parts[1] === "kanban" ? "kanban" : "list";
      if (parts[2] === "project" && parts[3]) {
        return { ...fallback, mode: "tasks", tasksLayout: layout, tasksNav: { kind: "project", projectId: Number(parts[3]) } };
      }
      if (parts[2] === "label" && parts[3]) {
        return { ...fallback, mode: "tasks", tasksLayout: layout, tasksNav: { kind: "label", labelId: Number(parts[3]) } };
      }
      if (parts[2] === "smart" && parts[3]) {
        return { ...fallback, mode: "tasks", tasksLayout: layout, tasksNav: { kind: "smart", key: parts[3] as SmartListKey } };
      }
      return { ...fallback, mode: "tasks", tasksLayout: layout };
    }
    if (rawHash.startsWith("calendar/")) {
      const v = rawHash.split("/")[1];
      if (v === "timeGridDay" || v === "timeGridWeek" || v === "dayGridMonth") {
        return { ...fallback, mode: "calendar", view: v };
      }
    }
    const stored = localStorage.getItem(NAV_STORAGE_KEY);
    if (stored) {
      return { ...fallback, ...(JSON.parse(stored) as Partial<PersistedUIState>) };
    }
  } catch {
    // ignore invalid hash/storage
  }
  return fallback;
}

export function App() {
  const initialUI = useMemo(() => loadInitialUIState(), []);
  const calendarRef = useRef<FullCalendar>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  const [mode, setMode] = useState<AppMode>(initialUI.mode);
  const [view, setView] = useState<CalendarViewMode>(initialUI.view);
  const [tasksLayout, setTasksLayout] = useState<TasksLayoutMode>(initialUI.tasksLayout);
  const [tasksNav, setTasksNav] = useState<TasksNavState>(initialUI.tasksNav);

  const [settings, setSettings] = useState<UISettings>(DEFAULT_SETTINGS);
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [labels, setLabels] = useState<LabelItem[]>([]);
  const [allTasks, setAllTasks] = useState<TaskItem[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);

  const [rangeTitle, setRangeTitle] = useState("Cadence");
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<"calendar" | "tasks">(initialUI.mode);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [showDone, setShowDone] = useState(false);

  const [drawer, setDrawer] = useState<DrawerSelection | null>(null);
  const [showCommand, setShowCommand] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showShares, setShowShares] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [contextMenu, setContextMenu] = useState<
    | { kind: "event"; event: CalendarEventItem; x: number; y: number }
    | { kind: "task"; task: TaskItem; x: number; y: number }
    | null
  >(null);

  const [pendingScope, setPendingScope] = useState<{
    actionLabel: string;
    run: (scope: RecurrenceScope) => Promise<void>;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: "event"; event: CalendarEventItem; scope: RecurrenceScope }
    | { kind: "task"; task: TaskItem }
    | null
  >(null);

  // Persist current view to URL hash + localStorage
  useEffect(() => {
    const state: PersistedUIState = { mode, view, tasksLayout, tasksNav };
    try {
      localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(state));
      if (mode === "calendar") {
        window.history.replaceState(null, "", `#calendar/${view}`);
      } else {
        const navSeg =
          tasksNav.kind === "project"
            ? `project/${tasksNav.projectId}`
            : tasksNav.kind === "label"
              ? `label/${tasksNav.labelId}`
              : `smart/${tasksNav.key}`;
        window.history.replaceState(null, "", `#tasks/${tasksLayout}/${navSeg}`);
      }
    } catch {
      // ignore storage/history errors
    }
  }, [mode, view, tasksLayout, tasksNav]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    try {
      localStorage.setItem("cadence_theme", settings.theme);
    } catch {
      // ignore storage quota errors
    }
  }, [settings.theme]);

  useEffect(() => {
    api
      .session()
      .then((res) => setAuthenticated(res.authenticated))
      .catch(() => setAuthenticated(false))
      .finally(() => setAuthChecked(true));
  }, []);

  const refreshEvents = useCallback(
    async (startIso?: string, endIso?: string) => {
      const targetStart = startIso || range?.start;
      const targetEnd = endIso || range?.end;
      if (!targetStart || !targetEnd) return;
      try {
        const data = await api.listEvents(targetStart, targetEnd);
        setEvents(data);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to load events");
      }
    },
    [range, notify],
  );

  const refreshTasks = useCallback(async () => {
    try {
      const [taskData, projData, lblData] = await Promise.all([
        api.listTasks(null, true),
        api.listProjects(),
        api.listLabels(),
      ]);
      setAllTasks(taskData);
      setProjects(projData);
      setLabels(lblData);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load tasks");
    }
  }, [notify]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const [s, cals] = await Promise.all([api.getSettings(), api.listCalendars()]);
      setSettings(s);
      setCalendars(cals);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load workspace");
    }
  }, [notify]);

  useEffect(() => {
    if (!authenticated) return;
    void refreshBootstrap();
    void refreshTasks();
  }, [authenticated, refreshBootstrap, refreshTasks]);

  useEffect(() => {
    if (!authenticated || !range) return;
    void refreshEvents(range.start, range.end);
  }, [authenticated, range, refreshEvents]);

  const visibleEvents = useMemo(
    () => events.filter((e) => !settings.hidden_calendars.includes(e.calendar_id)),
    [events, settings.hidden_calendars],
  );

  const sidebarTasks = useMemo(() => {
    return allTasks.filter((t) => {
      if (!showDone && t.done) return false;
      if (selectedProjectId !== null && t.project_id !== selectedProjectId) return false;
      return true;
    });
  }, [allTasks, showDone, selectedProjectId]);

  const openTaskCount = useMemo(() => allTasks.filter((t) => !t.done).length, [allTasks]);

  const changeView = useCallback((next: CalendarViewMode) => {
    setMode("calendar");
    setView(next);
    calendarRef.current?.getApi().changeView(next);
  }, []);

  const updateSettings = useCallback(
    async (updates: Partial<UISettings>) => {
      setSettings((prev) => ({ ...prev, ...updates }));
      try {
        const saved = await api.updateSettings(updates);
        setSettings(saved);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to save settings");
      }
    },
    [notify],
  );

  const openNewEventNow = useCallback(() => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    setDrawer({ kind: "new-event", start: start.toISOString(), end: end.toISOString(), allDay: false });
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowCommand((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        setContextMenu(null);
        setShowCommand(false);
        setShowSettings(false);
        setShowShares(false);
        setPendingScope(null);
        setPendingDelete(null);
        setDrawer(null);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === "1") {
        setMode("calendar");
        setMobileTab("calendar");
      } else if (k === "2") {
        setMode("tasks");
        setMobileTab("tasks");
      } else if (k === "d") changeView("timeGridDay");
      else if (k === "w") changeView("timeGridWeek");
      else if (k === "m") changeView("dayGridMonth");
      else if (k === "t") calendarRef.current?.getApi().today();
      else if (k === "n") openNewEventNow();
      else if (e.key === "[") calendarRef.current?.getApi().prev();
      else if (e.key === "]") calendarRef.current?.getApi().next();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authenticated, changeView, openNewEventNow]);

  if (!authChecked) return null;
  if (!authenticated) return <LoginScreen onSuccess={() => setAuthenticated(true)} />;

  async function handleToggleCalendar(calId: string) {
    const hidden = settings.hidden_calendars.includes(calId)
      ? settings.hidden_calendars.filter((id) => id !== calId)
      : [...settings.hidden_calendars, calId];
    await updateSettings({ hidden_calendars: hidden });
  }

  async function handleCreateCalendar(name: string, colorHex: string) {
    const created = await api.createCalendar(name, colorHex);
    setCalendars((prev) => [...prev, created]);
    notify(`Created calendar "${created.name}"`);
  }

  async function handleUpdateCalendar(id: string, name: string, colorHex: string) {
    const updated = await api.updateCalendar(id, { name, color_hex: colorHex });
    setCalendars((prev) => prev.map((c) => (c.id === id ? updated : c)));
    await refreshEvents();
    notify(`Updated calendar "${updated.name}"`);
  }

  async function handleDeleteCalendar(id: string) {
    await api.deleteCalendar(id);
    setCalendars((prev) => prev.filter((c) => c.id !== id));
    await Promise.all([refreshEvents(), refreshTasks()]);
    notify("Calendar deleted");
  }

  async function handleQuickAddTask(title: string) {
    await api.createTask({ title, project_id: selectedProjectId });
    await refreshTasks();
    notify("Task added");
  }

  async function handleToggleTaskDone(task: TaskItem) {
    await api.completeTask(task.id, !task.done);
    await Promise.all([refreshTasks(), refreshEvents()]);
  }

  async function handleToggleFavorite(task: TaskItem) {
    await api.updateTask(task.id, { is_favorite: !task.is_favorite });
    await refreshTasks();
  }

  async function handleExternalTaskDrop(taskId: number, startIso: string) {
    const task = allTasks.find((t) => t.id === taskId);
    const duration = task?.estimate_minutes && task.estimate_minutes > 0 ? task.estimate_minutes : 60;
    const defaultCal = calendars[0]?.id || null;
    await api.scheduleTask({
      task_id: taskId,
      start_datetime: startIso,
      duration_minutes: duration,
      calendar_id: defaultCal,
      color_hex: task?.hex_color || null,
    });
    await Promise.all([refreshEvents(), refreshTasks()]);
    notify("Task scheduled");
  }

  async function handleScheduleTaskQuick(task: TaskItem) {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    await handleExternalTaskDrop(task.id, start.toISOString());
    setDrawer(null);
  }

  async function handleSaveEvent(
    ev: CalendarEventItem,
    updates: Parameters<typeof api.updateEvent>[1],
  ) {
    const execute = async (scope: RecurrenceScope) => {
      await api.updateEvent(ev.uid, {
        ...updates,
        calendar_id: ev.calendar_id,
        scope,
        occurrence_start: ev.occurrence_start || ev.start,
      });
      setDrawer(null);
      await refreshEvents();
      notify("Event updated");
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Edit", run: execute });
    } else {
      await execute("all");
    }
  }

  function handleMoveOrResize(ev: CalendarEventItem, newStart: string, newEnd: string) {
    const execute = async (scope: RecurrenceScope) => {
      await api.updateEvent(ev.uid, {
        calendar_id: ev.calendar_id,
        scope,
        occurrence_start: ev.occurrence_start || ev.start,
        start_datetime: newStart,
        end_datetime: newEnd,
      });
      await refreshEvents();
      notify("Event rescheduled");
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Move", run: execute });
    } else {
      void execute("all");
    }
  }

  function handleRequestDeleteEvent(ev: CalendarEventItem) {
    const proceedWithScope = (scope: RecurrenceScope) => {
      if (ev.linked_total_count > 0 && scope === "all") {
        setPendingDelete({ kind: "event", event: ev, scope });
      } else {
        void api
          .deleteEvent(ev.uid, {
            calendar_id: ev.calendar_id,
            scope,
            occurrence_start: ev.occurrence_start || ev.start,
          })
          .then(async () => {
            setDrawer(null);
            await Promise.all([refreshEvents(), refreshTasks()]);
            notify("Event deleted");
          });
      }
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Delete", run: async (s) => proceedWithScope(s) });
    } else {
      proceedWithScope("all");
    }
  }

  function handleRequestDeleteTask(task: TaskItem) {
    if (task.linked_events.length > 0) {
      setPendingDelete({ kind: "task", task });
    } else {
      void api.deleteTask(task.id, false).then(async () => {
        setDrawer(null);
        await Promise.all([refreshTasks(), refreshEvents()]);
        notify("Task deleted");
      });
    }
  }

  async function handleDuplicateEvent(ev: CalendarEventItem) {
    await api.createEvent({
      title: `${ev.title} (copy)`,
      start_datetime: ev.start,
      end_datetime: ev.end,
      calendar_id: ev.calendar_id,
      all_day: ev.all_day,
      color_hex: ev.color_hex,
      description: ev.description,
      location: ev.location,
      timezone: ev.timezone || settings.timezone,
    });
    await refreshEvents();
    notify("Event duplicated");
  }

  return (
    <div className="app-shell">
      <TopBar
        mode={mode}
        title={rangeTitle}
        view={view}
        theme={settings.theme}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onPrev={() => calendarRef.current?.getApi().prev()}
        onNext={() => calendarRef.current?.getApi().next()}
        onToday={() => calendarRef.current?.getApi().today()}
        onViewChange={changeView}
        onOpenCommand={() => setShowCommand(true)}
        onNewEvent={openNewEventNow}
        onToggleTheme={() =>
          void updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" })
        }
        onOpenSettings={() => setShowSettings(true)}
      />

      <div className="mobile-tabs">
        <div className="segmented">
          <button
            type="button"
            className={mobileTab === "calendar" && mode === "calendar" ? "active" : ""}
            onClick={() => {
              setMode("calendar");
              setMobileTab("calendar");
            }}
          >
            Calendar
          </button>
          <button
            type="button"
            className={mode === "tasks" || mobileTab === "tasks" ? "active" : ""}
            onClick={() => {
              setMode("tasks");
              setMobileTab("tasks");
            }}
          >
            Tasks ({openTaskCount})
          </button>
        </div>
      </div>

      <div className="workspace">
        <AppRail
          mode={mode}
          openTaskCount={openTaskCount}
          onChangeMode={(next) => {
            setMode(next);
            setMobileTab(next);
          }}
        />

        {mode === "tasks" ? (
          <TasksView
            tasks={allTasks}
            projects={projects}
            labels={labels}
            navMode={tasksNav}
            onChangeNavMode={setTasksNav}
            layout={tasksLayout}
            onChangeLayout={setTasksLayout}
            taskViewMode={settings.task_view_mode}
            onChangeTaskViewMode={(m) => void updateSettings({ task_view_mode: m })}
            onRefreshAll={async () => {
              await Promise.all([refreshTasks(), refreshEvents()]);
            }}
            onSelectTask={(task) => setDrawer({ kind: "task", task })}
            onToggleTaskDone={handleToggleTaskDone}
            onToggleFavorite={handleToggleFavorite}
            onScheduleTask={handleScheduleTaskQuick}
            onRequestDeleteTask={handleRequestDeleteTask}
            onTaskContextMenu={(task, x, y) => setContextMenu({ kind: "task", task, x, y })}
            notify={notify}
          />
        ) : (
          <>
            <TaskSidebar
              className={`${!sidebarOpen ? "collapsed" : ""} ${mobileTab !== "tasks" ? "mobile-hidden" : ""}`}
              calendars={calendars}
              hiddenCalendars={settings.hidden_calendars}
              onToggleCalendar={(id) => void handleToggleCalendar(id)}
              onCreateCalendar={handleCreateCalendar}
              onUpdateCalendar={handleUpdateCalendar}
              onDeleteCalendar={handleDeleteCalendar}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={setSelectedProjectId}
              showDone={showDone}
              onToggleShowDone={() => setShowDone((v) => !v)}
              taskViewMode={settings.task_view_mode}
              tasks={sidebarTasks}
              onQuickAddTask={handleQuickAddTask}
              onToggleTaskDone={handleToggleTaskDone}
              onSelectTask={(task) => setDrawer({ kind: "task", task })}
              onTaskContextMenu={(task, x, y) => setContextMenu({ kind: "task", task, x, y })}
            />

            <CalendarView
              className={mobileTab !== "calendar" ? "mobile-hidden" : ""}
              calendarRef={calendarRef}
              view={view}
              settings={settings}
              events={visibleEvents}
              onDatesSet={(start, end, title) => {
                setRangeTitle(title);
                setRange((prev) =>
                  prev && prev.start === start && prev.end === end ? prev : { start, end },
                );
              }}
              onSelectSlot={(start, end, allDay) => setDrawer({ kind: "new-event", start, end, allDay })}
              onEventClick={(event) => setDrawer({ kind: "event", event })}
              onEventContextMenu={(event, x, y) => setContextMenu({ kind: "event", event, x, y })}
              onEventDrop={handleMoveOrResize}
              onEventResize={handleMoveOrResize}
              onExternalTaskDrop={(taskId, startIso) => void handleExternalTaskDrop(taskId, startIso)}
              onToggleEventComplete={(ev) => {
                const nextDone = ev.completion_state !== "all_done";
                void api.completeEvent(ev.uid, nextDone).then(async () => {
                  await Promise.all([refreshEvents(), refreshTasks()]);
                });
              }}
            />
          </>
        )}
      </div>

      {drawer && (
        <InspectorDrawer
          selection={drawer}
          calendars={calendars}
          projects={projects}
          labels={labels}
          onClose={() => setDrawer(null)}
          onRefreshTasks={async () => {
            await Promise.all([refreshTasks(), refreshEvents()]);
          }}
          onCreateEvent={async (payload) => {
            await api.createEvent({ ...payload, timezone: settings.timezone });
            setDrawer(null);
            await refreshEvents();
            notify("Event saved");
          }}
          onSaveEvent={handleSaveEvent}
          onRequestDeleteEvent={handleRequestDeleteEvent}
          onToggleLinkedTask={async (taskId, done) => {
            await api.completeTask(taskId, done);
            await Promise.all([refreshEvents(), refreshTasks()]);
            setDrawer(null);
          }}
          onUnlink={async (linkId) => {
            await api.unlink(linkId);
            await Promise.all([refreshEvents(), refreshTasks()]);
            setDrawer(null);
            notify("Link removed");
          }}
          onSaveTask={async (task, updates) => {
            await api.updateTask(task.id, updates);
            setDrawer(null);
            await Promise.all([refreshTasks(), refreshEvents()]);
            notify("Task saved");
          }}
          onSelectTaskById={(taskId) => {
            const target = allTasks.find((t) => t.id === taskId);
            if (target) setDrawer({ kind: "task", task: target });
          }}
          onScheduleTaskQuick={handleScheduleTaskQuick}
          onRequestDeleteTask={handleRequestDeleteTask}
        />
      )}

      {contextMenu?.kind === "event" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.event.title}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "edit",
              label: "Edit event",
              onSelect: () => setDrawer({ kind: "event", event: contextMenu.event }),
            },
            {
              id: "dup",
              label: "Duplicate",
              onSelect: () => void handleDuplicateEvent(contextMenu.event),
            },
            ...(contextMenu.event.linked_total_count > 0
              ? [
                  {
                    id: "toggle",
                    label:
                      contextMenu.event.completion_state === "all_done"
                        ? "Reopen linked tasks"
                        : "Complete linked tasks",
                    onSelect: () => {
                      void api
                        .completeEvent(
                          contextMenu.event.uid,
                          contextMenu.event.completion_state !== "all_done",
                        )
                        .then(() => Promise.all([refreshEvents(), refreshTasks()]));
                    },
                  },
                ]
              : []),
            {
              id: "del",
              label: "Delete event",
              danger: true,
              onSelect: () => handleRequestDeleteEvent(contextMenu.event),
            },
          ]}
          colorRow={{
            selectedHex: contextMenu.event.color_hex,
            onSelect: (hex) => {
              void api
                .updateEvent(contextMenu.event.uid, {
                  calendar_id: contextMenu.event.calendar_id,
                  color_hex: hex,
                })
                .then(async () => {
                  await refreshEvents();
                  notify("Color updated");
                });
            },
          }}
          submenuLabel="Move to calendar"
          submenuItems={calendars
            .filter((c) => c.id !== contextMenu.event.calendar_id)
            .map((c) => ({
              id: `move-${c.id}`,
              label: c.name,
              onSelect: () => {
                void api
                  .updateEvent(contextMenu.event.uid, {
                    calendar_id: contextMenu.event.calendar_id,
                    target_calendar_id: c.id,
                  })
                  .then(async () => {
                    await refreshEvents();
                    notify(`Moved to ${c.name}`);
                  });
              },
            }))}
        />
      )}

      {contextMenu?.kind === "task" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.task.title}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "edit",
              label: "Edit task",
              onSelect: () => setDrawer({ kind: "task", task: contextMenu.task }),
            },
            {
              id: "complete",
              label: contextMenu.task.done ? "Mark incomplete" : "Mark complete",
              onSelect: () => void handleToggleTaskDone(contextMenu.task),
            },
            {
              id: "star",
              label: contextMenu.task.is_favorite ? "Remove favorite" : "Add to favorites",
              onSelect: () => void handleToggleFavorite(contextMenu.task),
            },
            {
              id: "schedule",
              label: "Schedule on calendar",
              onSelect: () => void handleScheduleTaskQuick(contextMenu.task),
            },
            {
              id: "del",
              label: "Delete task",
              danger: true,
              onSelect: () => handleRequestDeleteTask(contextMenu.task),
            },
          ]}
          colorRow={{
            selectedHex: contextMenu.task.hex_color,
            onSelect: (hex) => {
              void api
                .updateTask(contextMenu.task.id, { hex_color: hex })
                .then(async () => {
                  await refreshTasks();
                  notify("Task color updated");
                });
            },
            onClear: contextMenu.task.hex_color
              ? () => {
                  void api
                    .updateTask(contextMenu.task.id, { hex_color: "" })
                    .then(() => refreshTasks());
                }
              : undefined,
          }}
          submenuLabel="Move to project"
          submenuItems={projects
            .filter((p) => p.id !== contextMenu.task.project_id)
            .map((p) => ({
              id: `proj-${p.id}`,
              label: p.title,
              onSelect: () => {
                void api
                  .updateTask(contextMenu.task.id, { project_id: p.id })
                  .then(async () => {
                    await refreshTasks();
                    notify(`Moved to ${p.title}`);
                  });
              },
            }))}
        />
      )}

      {showCommand && (
        <CommandPalette
          events={visibleEvents}
          tasks={allTasks}
          onClose={() => setShowCommand(false)}
          onAction={(action) => {
            if (action.type === "mode" && action.mode) {
              setMode(action.mode);
              setMobileTab(action.mode);
            } else if (action.type === "new-event") openNewEventNow();
            else if (action.type === "today") calendarRef.current?.getApi().today();
            else if (action.type === "view" && action.view) changeView(action.view);
            else if (action.type === "theme") {
              void updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" });
            } else if (action.type === "select-task" && action.task) {
              setDrawer({ kind: "task", task: action.task });
            } else if (action.type === "select-event" && action.event) {
              setDrawer({ kind: "event", event: action.event });
            }
          }}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onUpdate={(u) => void updateSettings(u)}
          onOpenShares={() => {
            setShowSettings(false);
            setShowShares(true);
          }}
          onLogout={() => {
            void api.logout().then(() => {
              setShowSettings(false);
              setAuthenticated(false);
            });
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showShares && (
        <ShareFeedsModal
          calendars={calendars}
          onClose={() => setShowShares(false)}
          notify={notify}
        />
      )}

      {pendingScope && (
        <ScopeDialog
          actionLabel={pendingScope.actionLabel}
          onSelect={(scope) => {
            const fn = pendingScope.run;
            setPendingScope(null);
            void fn(scope);
          }}
          onClose={() => setPendingScope(null)}
        />
      )}

      {pendingDelete && (
        <DeleteLinkedDialog
          kind={pendingDelete.kind}
          title={
            pendingDelete.kind === "event" ? pendingDelete.event.title : pendingDelete.task.title
          }
          linkedCount={
            pendingDelete.kind === "event"
              ? pendingDelete.event.linked_total_count
              : pendingDelete.task.linked_events.length
          }
          onConfirm={(deleteLinked) => {
            const target = pendingDelete;
            setPendingDelete(null);
            if (target.kind === "event") {
              void api
                .deleteEvent(target.event.uid, {
                  calendar_id: target.event.calendar_id,
                  scope: target.scope,
                  occurrence_start: target.event.occurrence_start || target.event.start,
                  delete_linked_tasks: deleteLinked,
                })
                .then(async () => {
                  setDrawer(null);
                  await Promise.all([refreshEvents(), refreshTasks()]);
                  notify(deleteLinked ? "Event and linked tasks deleted" : "Event deleted");
                });
            } else {
              void api.deleteTask(target.task.id, deleteLinked).then(async () => {
                setDrawer(null);
                await Promise.all([refreshTasks(), refreshEvents()]);
                notify(deleteLinked ? "Task and linked events deleted" : "Task deleted");
              });
            }
          }}
          onClose={() => setPendingDelete(null)}
        />
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
export default App;
