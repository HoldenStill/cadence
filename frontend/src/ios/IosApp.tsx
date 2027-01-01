import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type FullCalendar from "@fullcalendar/react";
import { AnimatePresence, MotionConfig } from "motion/react";
import {
  CalendarDays,
  CheckSquare,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings,
} from "lucide-react";
import { api, ApiError } from "../api/client";
import { isTauriRuntime, listenDesktop } from "../desktop/bridge";
import { CalendarView } from "../components/CalendarView";
import { CommandPalette } from "../components/CommandPalette";
import { DeleteLinkedDialog } from "../components/DeleteLinkedDialog";
import { InspectorDrawer, type DrawerSelection } from "../components/InspectorDrawer";
import { QuickAddSheet, type QuickAddKind } from "../components/QuickAddSheet";
import { ScopeDialog } from "../components/ScopeDialog";
import { TaskSidebar } from "../components/TaskSidebar";
import { TasksView, type TasksNavState } from "../components/TasksView";
import { clearSnapshot, loadSnapshot, saveSnapshot } from "../utils/cache";
import { applyThemeSettings } from "../utils/theme";
import type {
  CalendarEventItem,
  CalendarInfo,
  CalendarViewMode,
  LabelItem,
  ProjectInfo,
  RecurrenceScope,
  TaskItem,
  TasksLayoutMode,
  UISettings,
} from "../types";
import { IOS_TABS, iosBridge, isNativeIosRuntime, setHapticsEnabledCache, type IosTabId } from "./bridge";
import { IosLoginScreen } from "./components/IosLoginScreen";
import { IosOnboarding } from "./components/IosOnboarding";
import { IosSettingsView } from "./components/IosSettingsView";

const ExternalCalendarsModal = lazy(() =>
  import("../components/ExternalCalendarsModal").then((m) => ({
    default: m.ExternalCalendarsModal,
  })),
);

const DEFAULT_SETTINGS: UISettings = {
  theme: "dark",
  theme_preset: "slate",
  custom_accent: "",
  motion_mode: "system",
  timezone: "America/Chicago",
  force_timezone: true,
  clock_format: "12h",
  week_start: 0,
  working_hours_start: "09:00",
  working_hours_end: "17:00",
  default_event_duration: 60,
  default_calendar_id: "",
  default_project_id: null,
  task_view_mode: "tree",
  hidden_calendars: [],
  sync_interval_seconds: 45,
  grid_start_hour: 6,
  ui_density: "comfortable",
  web_notifications_enabled: false,
  default_event_lead_minutes: 15,
};

export function IosApp() {
  const nativeIos = isNativeIosRuntime();
  const initialSnapshot = useMemo(() => loadSnapshot(), []);
  const calendarRef = useRef<FullCalendar>(null);

  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [needsServerSetup, setNeedsServerSetup] = useState(false);
  const [activeServerUrl, setActiveServerUrl] = useState<string | undefined>(undefined);

  const [tab, setTab] = useState<IosTabId>("tasks");
  const [view, setView] = useState<CalendarViewMode>("timeGridDay");
  const [tasksLayout, setTasksLayout] = useState<TasksLayoutMode>("list");
  const [tasksNav, setTasksNav] = useState<TasksNavState>({ kind: "smart", key: "all" });

  const [settings, setSettings] = useState<UISettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...(initialSnapshot?.settings || {}),
  }));
  const [calendars, setCalendars] = useState<CalendarInfo[]>(() => initialSnapshot?.calendars || []);
  const [projects, setProjects] = useState<ProjectInfo[]>(() => initialSnapshot?.projects || []);
  const [labels, setLabels] = useState<LabelItem[]>(() => initialSnapshot?.labels || []);
  const [allTasks, setAllTasks] = useState<TaskItem[]>(() => initialSnapshot?.tasks || []);
  const [events, setEvents] = useState<CalendarEventItem[]>(() => initialSnapshot?.events || []);

  const [rangeTitle, setRangeTitle] = useState("Calendar");
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [drawer, setDrawer] = useState<DrawerSelection | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddKind, setQuickAddKind] = useState<QuickAddKind>("task");
  const [showExternalCals, setShowExternalCals] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [pendingScope, setPendingScope] = useState<{
    actionLabel: string;
    run: (scope: RecurrenceScope) => Promise<void>;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: "event"; event: CalendarEventItem; scope: RecurrenceScope }
    | { kind: "task"; task: TaskItem }
    | null
  >(null);

  const notify = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 2600);
  }, []);

  const openTaskCount = useMemo(() => allTasks.filter((t) => !t.done).length, [allTasks]);

  const visibleEvents = useMemo(() => {
    const hidden = new Set(settings.hidden_calendars || []);
    return events.filter((e) => !hidden.has(e.calendar_id));
  }, [events, settings.hidden_calendars]);

  // Apply theme + push native iOS window/UITabBar appearance
  useEffect(() => {
    applyThemeSettings(settings);
    requestAnimationFrame(() => {
      const cs = getComputedStyle(document.documentElement);
      const accent = cs.getPropertyValue("--accent-primary").trim() || "#5b8def";
      const bg = cs.getPropertyValue("--bg-canvas").trim() || (settings.theme === "dark" ? "#000000" : "#f2f2f7");
      void iosBridge.setAppearance({
        theme: settings.theme,
        accentHex: accent,
        backgroundHex: bg,
      });
    });
  }, [settings]);

  // Configure native UIKit UITabBar once on startup and listen for native tab taps
  useEffect(() => {
    if (!nativeIos) return;
    let disposed = false;
    void iosBridge.getSettings().then((s) => {
      if (!disposed) setHapticsEnabledCache(s.haptics_enabled);
    });

    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue("--accent-primary").trim() || "#5b8def";
    void iosBridge
      .configureTabBar({
        tabs: IOS_TABS,
        selectedId: tab,
        accentHex: accent,
        theme: settings.theme,
        visible: false,
      })
      .then((h) => {
        if (!disposed && h > 0) {
          document.documentElement.style.setProperty("--ios-native-tabbar-height", `${Math.ceil(h)}px`);
        }
      });

    const onNativeTab = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: IosTabId }>).detail;
      if (detail?.id) {
        setMobileNavOpen(false);
        setTab(detail.id);
      }
    };
    window.addEventListener("cadence-ios-tab", onNativeTab);
    return () => {
      disposed = true;
      window.removeEventListener("cadence-ios-tab", onNativeTab);
    };
    // Run once on mount; appearance/selection/visibility synced by dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeIos]);

  const modalBlockingTabBar =
    !authChecked ||
    needsServerSetup ||
    !authenticated ||
    Boolean(drawer) ||
    quickAddOpen ||
    Boolean(pendingScope) ||
    Boolean(pendingDelete) ||
    mobileNavOpen ||
    showExternalCals;

  useEffect(() => {
    if (!nativeIos) return;
    void iosBridge.setTabBarVisible(!modalBlockingTabBar);
  }, [nativeIos, modalBlockingTabBar]);

  useEffect(() => {
    if (!nativeIos) return;
    void iosBridge.setTabBarSelected(tab);
  }, [nativeIos, tab]);

  useEffect(() => {
    if (!nativeIos) return;
    const badge = openTaskCount > 0 ? (openTaskCount > 99 ? "99+" : String(openTaskCount)) : null;
    void iosBridge.setTabBarBadge("tasks", badge);
    void iosBridge.setAppBadge(openTaskCount);
  }, [nativeIos, openTaskCount]);

  // Persist lightweight snapshot cache in memory / localStorage
  useEffect(() => {
    if (!authenticated) return;
    saveSnapshot({
      settings,
      calendars,
      projects,
      labels,
      tasks: allTasks,
      events,
    });
  }, [authenticated, settings, calendars, projects, labels, allTasks, events]);

  const refreshEvents = useCallback(
    async (customRange?: { start: string; end: string }) => {
      const r = customRange || range;
      if (!r) return;
      const list = await api.listEvents(r.start, r.end);
      setEvents(list);
    },
    [range],
  );

  const refreshTasks = useCallback(async () => {
    const [p, l, t] = await Promise.all([api.listProjects(), api.listLabels(), api.listTasks()]);
    setProjects(p);
    setLabels(l);
    setAllTasks(t);
  }, []);

  const refreshCalendars = useCallback(async () => {
    const cals = await api.listCalendars();
    setCalendars(cals);
  }, []);

  const refreshAll = useCallback(async () => {
    setSyncing(true);
    try {
      const [s, cals, p, l, t] = await Promise.all([
        api.getSettings(),
        api.listCalendars(),
        api.listProjects(),
        api.listLabels(),
        api.listTasks(),
      ]);
      setSettings((cur) => ({ ...cur, ...s }));
      setCalendars(cals);
      setProjects(p);
      setLabels(l);
      setAllTasks(t);
      if (range) {
        const evs = await api.listEvents(range.start, range.end);
        setEvents(evs);
      }
      if (nativeIos) {
        void iosBridge.rescheduleNotifications();
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthenticated(false);
      } else {
        notify(err instanceof Error ? err.message : "Sync failed");
      }
    } finally {
      setSyncing(false);
    }
  }, [range, nativeIos, notify]);

  const checkBootstrap = useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const store = await iosBridge.listProfiles();
        if (!store.active_profile_id || store.profiles.length === 0) {
          setNeedsServerSetup(true);
          setAuthenticated(false);
          setAuthChecked(true);
          return;
        }
        const active = store.profiles.find((p) => p.id === store.active_profile_id);
        setActiveServerUrl(active?.url);
        setNeedsServerSetup(false);
      }
      const res = await api.session();
      setAuthenticated(Boolean(res.authenticated));
    } catch {
      setAuthenticated(false);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void checkBootstrap();
  }, [checkBootstrap]);

  useEffect(() => {
    if (!authenticated) return;
    void refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated]);

  useEffect(() => {
    if (!nativeIos) return;
    let unlisten: (() => void) | undefined;
    void listenDesktop<number>("sync:replayed", () => {
      void refreshAll();
    }).then((fn) => {
      unlisten = fn;
    });
    const onVis = () => {
      if (document.visibilityState === "hidden") {
        void iosBridge.rescheduleNotifications();
      } else if (authenticated) {
        void refreshAll();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      unlisten?.();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [nativeIos, authenticated, refreshAll]);

  const updateSettings = useCallback(
    (updates: Partial<UISettings>) => {
      setSettings((cur) => {
        const next = { ...cur, ...updates };
        void api.updateSettings(updates).catch(() => {});
        return next;
      });
    },
    [],
  );

  const changeView = useCallback((next: CalendarViewMode) => {
    iosBridge.haptic("selection");
    setView(next);
    const calApi = calendarRef.current?.getApi();
    if (calApi && next !== "agenda") {
      calApi.changeView(next);
    }
  }, []);

  const handleToggleTaskDone = useCallback(
    async (task: TaskItem) => {
      const nextDone = !task.done;
      iosBridge.haptic(nextDone ? "success" : "light");
      setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, done: nextDone } : t)));
      try {
        await api.completeTask(task.id, nextDone);
        await refreshTasks();
      } catch (err) {
        setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, done: task.done } : t)));
        notify(err instanceof Error ? err.message : "Failed to update task");
      }
    },
    [refreshTasks, notify],
  );

  const handleToggleFavorite = useCallback(
    async (task: TaskItem) => {
      iosBridge.haptic("selection");
      const nextFav = !task.is_favorite;
      setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, is_favorite: nextFav } : t)));
      try {
        await api.updateTask(task.id, { is_favorite: nextFav });
      } catch (err) {
        setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, is_favorite: task.is_favorite } : t)));
        notify(err instanceof Error ? err.message : "Failed to update task");
      }
    },
    [notify],
  );

  const handleOptimisticTaskPatch = useCallback(
    async (
      taskId: number,
      patch: Partial<TaskItem>,
      request: () => Promise<unknown>,
      successMsg?: string,
    ) => {
      setAllTasks((cur) => cur.map((t) => (t.id === taskId ? { ...t, ...patch } : t)));
      try {
        await request();
        if (successMsg) notify(successMsg);
      } catch (err) {
        await refreshTasks();
        notify(err instanceof Error ? err.message : "Failed to save task");
      }
    },
    [refreshTasks, notify],
  );

  const handleScheduleTask = useCallback(
    async (task: TaskItem) => {
      const start = new Date();
      start.setMinutes(0, 0, 0);
      start.setHours(start.getHours() + 1);
      const dur = task.estimate_minutes || settings.default_event_duration || 60;
      try {
        await api.scheduleTask({
          task_id: task.id,
          start_datetime: start.toISOString(),
          duration_minutes: dur,
          calendar_id: settings.default_calendar_id || calendars[0]?.id || undefined,
        });
        iosBridge.haptic("success");
        notify(`Scheduled "${task.title}"`);
        await Promise.all([refreshTasks(), refreshEvents()]);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to schedule task");
      }
    },
    [settings.default_event_duration, settings.default_calendar_id, calendars, refreshTasks, refreshEvents, notify],
  );

  const handleRequestDeleteTask = useCallback(
    (task: TaskItem) => {
      if (task.linked_events.length > 0) {
        setPendingDelete({ kind: "task", task });
        return;
      }
      iosBridge.haptic("warning");
      void api
        .deleteTask(task.id, false)
        .then(() => {
          setAllTasks((cur) => cur.filter((t) => t.id !== task.id));
          setDrawer(null);
          notify("Task deleted");
        })
        .catch((err) => notify(err instanceof Error ? err.message : "Delete failed"));
    },
    [notify],
  );

  const handleRequestDeleteEvent = useCallback(
    (ev: CalendarEventItem) => {
      const proceed = (scope: RecurrenceScope) => {
        if (ev.linked_tasks.length > 0) {
          setPendingDelete({ kind: "event", event: ev, scope });
          return;
        }
        iosBridge.haptic("warning");
        void api
          .deleteEvent(ev.uid, {
            calendar_id: ev.calendar_id,
            scope,
            occurrence_start: ev.occurrence_start,
            delete_linked_tasks: false,
          })
          .then(async () => {
            setDrawer(null);
            await refreshEvents();
            notify("Event deleted");
          })
          .catch((err) => notify(err instanceof Error ? err.message : "Delete failed"));
      };

      if (ev.is_recurring) {
        setPendingScope({
          actionLabel: "Delete",
          run: async (scope) => {
            setPendingScope(null);
            proceed(scope);
          },
        });
      } else {
        proceed("all");
      }
    },
    [refreshEvents, notify],
  );

  if (!authChecked) {
    return (
      <div className="ios-auth-shell" style={{ alignItems: "center" }}>
        <div style={{ color: "var(--text-muted)", fontSize: 15 }}>Loading Cadence…</div>
      </div>
    );
  }

  if (needsServerSetup) {
    return (
      <IosOnboarding
        onConnected={() => {
          setNeedsServerSetup(false);
          setAuthChecked(false);
          void checkBootstrap();
        }}
      />
    );
  }

  if (!authenticated) {
    return (
      <IosLoginScreen
        serverUrl={activeServerUrl}
        onSuccess={() => setAuthenticated(true)}
        onChangeServer={() => setNeedsServerSetup(true)}
      />
    );
  }

  const pageTitle =
    tab === "calendar"
      ? rangeTitle
      : tab === "tasks"
        ? "Tasks"
        : tab === "search"
          ? "Search"
          : "Settings";

  return (
    <MotionConfig reducedMotion={settings.motion_mode === "reduced" ? "always" : "user"}>
      <div className="ios-shell">
        <header className="ios-topbar">
          {(tab === "calendar" || tab === "tasks") ? (
            <button
              type="button"
              className="ios-glass-circle"
              aria-label={tab === "calendar" ? "Open calendars" : "Open lists"}
              onClick={() => {
                iosBridge.haptic("light");
                setMobileNavOpen(true);
              }}
            >
              <Menu size={18} />
            </button>
          ) : (
            <div style={{ width: 38 }} />
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {tab === "calendar" && (
              <button
                type="button"
                className="ios-glass-pill"
                onClick={() => {
                  iosBridge.haptic("selection");
                  calendarRef.current?.getApi().today();
                }}
              >
                Today
              </button>
            )}
            <button
              type="button"
              className="ios-glass-circle"
              aria-label="Sync now"
              onClick={() => {
                iosBridge.haptic("light");
                void refreshAll();
              }}
            >
              <RefreshCw size={16} className={syncing ? "spin" : ""} />
            </button>
          </div>
        </header>

        <div className="ios-large-title-row">
          <h1 className="ios-large-title">{pageTitle}</h1>
          {tab === "tasks" && (
            <span className="ios-large-subtitle tabular">
              {openTaskCount} open
            </span>
          )}
        </div>

        {tab === "calendar" && (
          <div className="ios-cal-controls">
            <div className="ios-cal-segmented" role="tablist" aria-label="Calendar view">
              {(
                [
                  ["timeGridDay", "Day"],
                  ["timeGrid3Day", "3-Day"],
                  ["dayGridMonth", "Month"],
                  ["agenda", "Agenda"],
                ] as [CalendarViewMode, string][]
              ).map(([modeKey, label]) => (
                <button
                  key={modeKey}
                  type="button"
                  role="tab"
                  aria-selected={view === modeKey}
                  className={`ios-cal-seg-btn ${view === modeKey ? "active" : ""}`}
                  onClick={() => changeView(modeKey)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        <main className="ios-workspace">
          <section className={`ios-tab-pane ${tab !== "calendar" ? "is-hidden" : ""}`}>
            <CalendarView
              calendarRef={calendarRef}
              view={view}
              settings={settings}
              events={visibleEvents}
              onDatesSet={(start, end, title) => {
                setRangeTitle(title);
                setRange({ start, end });
                void api.listEvents(start, end).then(setEvents).catch(() => {});
              }}
              onSelectSlot={(start, end, allDay) => {
                iosBridge.haptic("light");
                setDrawer({ kind: "new-event", start, end, allDay });
              }}
              onEventClick={(ev) => {
                iosBridge.haptic("light");
                setDrawer({ kind: "event", event: ev });
              }}
              onEventContextMenu={() => {}}
              onEventDrop={(ev, newStart, newEnd) => {
                void api
                  .updateEvent(ev.uid, {
                    calendar_id: ev.calendar_id,
                    start_datetime: newStart,
                    end_datetime: newEnd,
                    scope: ev.is_recurring ? "single" : "all",
                    occurrence_start: ev.occurrence_start,
                  })
                  .then(() => refreshEvents());
              }}
              onEventResize={(ev, newStart, newEnd) => {
                void api
                  .updateEvent(ev.uid, {
                    calendar_id: ev.calendar_id,
                    start_datetime: newStart,
                    end_datetime: newEnd,
                    scope: ev.is_recurring ? "single" : "all",
                    occurrence_start: ev.occurrence_start,
                  })
                  .then(() => refreshEvents());
              }}
              onExternalTaskDrop={() => {}}
              onToggleEventComplete={(ev) => {
                if (ev.linked_tasks.length > 0) {
                  const nextDone = ev.completion_state !== "all_done";
                  void Promise.all(ev.linked_tasks.map((lt) => api.completeTask(lt.task_id, nextDone)))
                    .then(() => Promise.all([refreshTasks(), refreshEvents()]));
                }
              }}
              onSwipePrev={() => {
                iosBridge.haptic("selection");
                calendarRef.current?.getApi().prev();
              }}
              onSwipeNext={() => {
                iosBridge.haptic("selection");
                calendarRef.current?.getApi().next();
              }}
              onQuickAddAtDate={(dateYmd) => {
                iosBridge.haptic("light");
                setDrawer({
                  kind: "new-event",
                  start: `${dateYmd}T09:00:00`,
                  end: `${dateYmd}T10:00:00`,
                  allDay: false,
                });
              }}
            />
          </section>

          <section className={`ios-tab-pane ${tab !== "tasks" ? "is-hidden" : ""}`}>
            <TasksView
              tasks={allTasks}
              projects={projects}
              labels={labels}
              navMode={tasksNav}
              onChangeNavMode={setTasksNav}
              mobileNavOpen={mobileNavOpen}
              onCloseMobileNav={() => setMobileNavOpen(false)}
              layout={tasksLayout}
              onChangeLayout={setTasksLayout}
              taskViewMode={settings.task_view_mode}
              onChangeTaskViewMode={(mode) => updateSettings({ task_view_mode: mode })}
              onRefreshAll={refreshAll}
              onOptimisticTaskPatch={handleOptimisticTaskPatch}
              onOptimisticTaskCreate={(temp) => setAllTasks((cur) => [temp, ...cur])}
              onOptimisticTaskReplace={(tempId, real) =>
                setAllTasks((cur) =>
                  real
                    ? cur.map((t) => (t.id === tempId ? real : t))
                    : cur.filter((t) => t.id !== tempId),
                )
              }
              onSelectTask={(t) => {
                iosBridge.haptic("light");
                setDrawer({ kind: "task", task: t });
              }}
              onToggleTaskDone={handleToggleTaskDone}
              onToggleFavorite={handleToggleFavorite}
              onScheduleTask={handleScheduleTask}
              onRequestDeleteTask={handleRequestDeleteTask}
              onTaskContextMenu={() => {}}
              notify={notify}
            />
          </section>

          <section className={`ios-tab-pane ${tab !== "search" ? "is-hidden" : ""}`}>
            <div className="ios-search-wrap">
              <CommandPalette
                variant="page"
                events={visibleEvents}
                tasks={allTasks}
                onClose={() => setTab("tasks")}
                onAction={(action) => {
                  iosBridge.haptic("selection");
                  if (action.type === "mode" && action.mode) {
                    if (
                      action.mode === "calendar" ||
                      action.mode === "tasks" ||
                      action.mode === "search" ||
                      action.mode === "settings"
                    ) {
                      setTab(action.mode);
                    }
                  } else if (action.type === "new-event") {
                    setQuickAddKind("event");
                    setQuickAddOpen(true);
                  } else if (action.type === "today") {
                    setTab("calendar");
                    calendarRef.current?.getApi().today();
                  } else if (action.type === "view" && action.view) {
                    setTab("calendar");
                    changeView(action.view);
                  } else if (action.type === "theme") {
                    updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" });
                  } else if (action.type === "select-task" && action.task) {
                    setDrawer({ kind: "task", task: action.task });
                  } else if (action.type === "select-event" && action.event) {
                    setDrawer({ kind: "event", event: action.event });
                  }
                }}
              />
            </div>
          </section>

          <section className={`ios-tab-pane ${tab !== "settings" ? "is-hidden" : ""}`}>
            <IosSettingsView
              uiSettings={settings}
              onUpdateUiSettings={updateSettings}
              onOpenExternalCalendars={() => setShowExternalCals(true)}
              onSyncNow={refreshAll}
              onProfileSwitched={() => {
                clearSnapshot();
                setAuthChecked(false);
                void checkBootstrap();
              }}
              onClearCache={() => {
                clearSnapshot();
                notify("Local cache cleared");
                void refreshAll();
              }}
              onLogout={() => {
                void api.logout().finally(() => {
                  clearSnapshot();
                  setAuthenticated(false);
                });
              }}
              notify={notify}
            />
          </section>
        </main>

        {/* Calendar Drawer */}
        {tab === "calendar" && mobileNavOpen && (
          <div className="modal-backdrop" onClick={() => setMobileNavOpen(false)}>
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                top: 0,
                left: 0,
                bottom: 0,
                width: "84vw",
                maxWidth: 320,
                background: "var(--bg-surface)",
                paddingTop: "env(safe-area-inset-top, 0px)",
                zIndex: 80,
                overflowY: "auto",
              }}
            >
              <TaskSidebar
                className="mobile-open"
                onCloseMobileNav={() => setMobileNavOpen(false)}
                calendars={calendars}
                hiddenCalendars={settings.hidden_calendars || []}
                onToggleCalendar={(id) => {
                  const cur = new Set(settings.hidden_calendars || []);
                  if (cur.has(id)) cur.delete(id);
                  else cur.add(id);
                  updateSettings({ hidden_calendars: Array.from(cur) });
                }}
                onCreateCalendar={async (name, color) => {
                  await api.createCalendar(name, color);
                  await refreshCalendars();
                }}
                onUpdateCalendar={async (id, name, color) => {
                  await api.updateCalendar(id, { name, color_hex: color });
                  await refreshCalendars();
                }}
                onDeleteCalendar={async (id) => {
                  await api.deleteCalendar(id);
                  await Promise.all([refreshCalendars(), refreshEvents()]);
                }}
                onOpenExternalCalendars={() => {
                  setMobileNavOpen(false);
                  setShowExternalCals(true);
                }}
                projects={projects}
                selectedProjectId={selectedProjectId}
                onSelectProject={setSelectedProjectId}
                showDone={showDone}
                onToggleShowDone={() => setShowDone((v) => !v)}
                taskViewMode={settings.task_view_mode}
                tasks={allTasks}
                onQuickAddTask={async (title) => {
                  await api.createTask({
                    title,
                    project_id: selectedProjectId ?? settings.default_project_id,
                  });
                  await refreshTasks();
                }}
                onToggleTaskDone={handleToggleTaskDone}
                onSelectTask={(t) => {
                  setMobileNavOpen(false);
                  setDrawer({ kind: "task", task: t });
                }}
                onTaskContextMenu={() => {}}
              />
            </div>
          </div>
        )}

        {/* Floating Quick Add Button */}
        {(tab === "calendar" || tab === "tasks") && !modalBlockingTabBar && (
          <button
            type="button"
            className="ios-fab"
            aria-label={tab === "calendar" ? "Quick add event" : "Quick add task"}
            onClick={() => {
              iosBridge.haptic("medium");
              setQuickAddKind(tab === "calendar" ? "event" : "task");
              setQuickAddOpen(true);
            }}
          >
            <Plus size={26} strokeWidth={2.4} />
          </button>
        )}

        {/* Web preview fallback tab bar when native UIKit UITabBar isn't mounted */}
        {!nativeIos && !modalBlockingTabBar && (
          <nav className="ios-preview-tabbar" aria-label="iOS navigation preview">
            {(
              [
                ["calendar", "Calendar", CalendarDays],
                ["tasks", "Tasks", CheckSquare],
                ["search", "Search", Search],
                ["settings", "Settings", Settings],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                className={`ios-preview-tab ${tab === id ? "active" : ""}`}
                onClick={() => setTab(id)}
              >
                <Icon size={21} strokeWidth={tab === id ? 2.2 : 1.75} />
                {id === "tasks" && openTaskCount > 0 && (
                  <span className="ios-preview-badge">
                    {openTaskCount > 99 ? "99+" : openTaskCount}
                  </span>
                )}
                <span>{label}</span>
              </button>
            ))}
          </nav>
        )}

        <QuickAddSheet
          open={quickAddOpen}
          initialKind={quickAddKind}
          calendars={calendars}
          projects={projects}
          defaultCalendarId={settings.default_calendar_id || calendars[0]?.id}
          defaultProjectId={settings.default_project_id}
          defaultEventDuration={settings.default_event_duration}
          onClose={() => setQuickAddOpen(false)}
          onCreateTask={async (payload) => {
            await api.createTask(payload);
            iosBridge.haptic("success");
            notify("Task added");
            await refreshTasks();
          }}
          onCreateEvent={async (payload) => {
            await api.createEvent(payload);
            iosBridge.haptic("success");
            notify("Event created");
            await refreshEvents();
          }}
        />

        <AnimatePresence>
          {drawer && (
            <InspectorDrawer
              key={
                drawer.kind === "task"
                  ? `task-${drawer.task.id}`
                  : drawer.kind === "event"
                    ? `ev-${drawer.event.uid}-${drawer.event.start}`
                    : `new-${drawer.start}`
              }
              selection={drawer}
              calendars={calendars}
              projects={projects}
              labels={labels}
              onClose={() => setDrawer(null)}
              onRefreshTasks={refreshTasks}
              onCreateEvent={async (payload) => {
                await api.createEvent(payload);
                iosBridge.haptic("success");
                setDrawer(null);
                await refreshEvents();
                notify("Event created");
              }}
              onSaveEvent={async (ev, updates) => {
                const runSave = async (scope: RecurrenceScope) => {
                  await api.updateEvent(ev.uid, {
                    calendar_id: ev.calendar_id,
                    ...updates,
                    scope,
                    occurrence_start: ev.occurrence_start,
                  });
                  iosBridge.haptic("success");
                  setDrawer(null);
                  await refreshEvents();
                  notify("Event updated");
                };
                if (ev.is_recurring) {
                  setPendingScope({
                    actionLabel: "Update",
                    run: async (scope) => {
                      setPendingScope(null);
                      await runSave(scope);
                    },
                  });
                } else {
                  await runSave("all");
                }
              }}
              onRequestDeleteEvent={handleRequestDeleteEvent}
              onToggleLinkedTask={async (taskId, done) => {
                await api.completeTask(taskId, done);
                await Promise.all([refreshTasks(), refreshEvents()]);
              }}
              onUnlink={async (linkId) => {
                await api.unlink(linkId);
                await Promise.all([refreshTasks(), refreshEvents()]);
              }}
              onSaveTask={async (task, updates) => {
                await api.updateTask(task.id, updates);
                iosBridge.haptic("success");
                setDrawer(null);
                await refreshTasks();
                notify("Task saved");
              }}
              onRequestDeleteTask={handleRequestDeleteTask}
              onScheduleTaskQuick={handleScheduleTask}
            />
          )}
        </AnimatePresence>

        {pendingScope && (
          <ScopeDialog
            actionLabel={pendingScope.actionLabel}
            onSelect={(scope) => void pendingScope.run(scope)}
            onClose={() => setPendingScope(null)}
          />
        )}

        {pendingDelete && (
          <DeleteLinkedDialog
            kind={pendingDelete.kind}
            title={pendingDelete.kind === "event" ? pendingDelete.event.title : pendingDelete.task.title}
            linkedCount={
              pendingDelete.kind === "event"
                ? pendingDelete.event.linked_tasks.length
                : pendingDelete.task.linked_events.length
            }
            onConfirm={(deleteLinked) => {
              const target = pendingDelete;
              setPendingDelete(null);
              iosBridge.haptic("warning");
              if (target.kind === "event") {
                void api
                  .deleteEvent(target.event.uid, {
                    calendar_id: target.event.calendar_id,
                    scope: target.scope,
                    occurrence_start: target.event.occurrence_start,
                    delete_linked_tasks: deleteLinked,
                  })
                  .then(() => Promise.all([refreshEvents(), refreshTasks()]))
                  .then(() => {
                    setDrawer(null);
                    notify("Event deleted");
                  });
              } else {
                void api
                  .deleteTask(target.task.id, deleteLinked)
                  .then(() => Promise.all([refreshTasks(), refreshEvents()]))
                  .then(() => {
                    setDrawer(null);
                    notify("Task deleted");
                  });
              }
            }}
            onClose={() => setPendingDelete(null)}
          />
        )}

        {showExternalCals && (
          <Suspense fallback={null}>
            <ExternalCalendarsModal
              calendars={calendars}
              onChanged={async () => {
                await Promise.all([refreshCalendars(), refreshEvents()]);
              }}
              onClose={() => setShowExternalCals(false)}
              notify={notify}
            />
          </Suspense>
        )}

        {toast && <div className="ios-toast">{toast}</div>}
      </div>
    </MotionConfig>
  );
}
