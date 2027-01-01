import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type FullCalendar from "@fullcalendar/react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { api, ApiError } from "./api/client";
import { desktop, isTauriRuntime, listenDesktop, type SyncStatusSnapshot } from "./desktop/bridge";
import { AppRail } from "./components/AppRail";
import { CalendarView } from "./components/CalendarView";
import { CommandPalette } from "./components/CommandPalette";
import { ContextMenu } from "./components/ContextMenu";
import { DeleteLinkedDialog } from "./components/DeleteLinkedDialog";
import { DragDeleteZone } from "./components/DragDeleteZone";
import { isPointInDeleteZone, reparentTaskList } from "./utils/drag";
import { InspectorDrawer, type DrawerSelection } from "./components/InspectorDrawer";
import { LoginScreen } from "./components/LoginScreen";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { QuickAddSheet, type QuickAddKind } from "./components/QuickAddSheet";
import { MobileBottomBar } from "./components/MobileBottomBar";
import { ScopeDialog } from "./components/ScopeDialog";
import { ScheduleTaskPopover } from "./components/ScheduleTaskPopover";
import { ServerOnboarding } from "./components/ServerOnboarding";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TaskSidebar } from "./components/TaskSidebar";
import { TasksView, type TasksNavState } from "./components/TasksView";
import { TopBar } from "./components/TopBar";
import { useWebNotifications } from "./utils/webNotifications";

const LocalBackendConfirmModal = lazy(() =>
  import("./components/LocalBackendConfirmModal").then((m) => ({
    default: m.LocalBackendConfirmModal,
  })),
);
const ShareFeedsModal = lazy(() =>
  import("./components/ShareFeedsModal").then((m) => ({
    default: m.ShareFeedsModal,
  })),
);
const ExternalCalendarsModal = lazy(() =>
  import("./components/ExternalCalendarsModal").then((m) => ({
    default: m.ExternalCalendarsModal,
  })),
);
import { clearSnapshot, loadSnapshot, saveSnapshot } from "./utils/cache";
import { applyThemeSettings } from "./utils/theme";
import { useUndoHistory } from "./utils/useUndoHistory";
import type {
  AppMode,
  CalendarEventItem,
  CalendarInfo,
  CalendarViewMode,
  LabelItem,
  LinkedEventSummary,
  ProjectInfo,
  RecurrenceScope,
  SmartListKey,
  TaskItem,
  TasksLayoutMode,
  UISettings,
} from "./types";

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

const NAV_STORAGE_KEY = "cadence_ui_state";

interface PersistedUIState {
  mode: AppMode;
  view: CalendarViewMode;
  tasksLayout: TasksLayoutMode;
  tasksNav: TasksNavState;
  settingsTab?: SettingsTab;
}

const VALID_SETTINGS_TABS: SettingsTab[] = [
  "appearance",
  "calendar",
  "tasks",
  "data",
  "desktop",
  "shortcuts",
];

function parseUIHash(raw: string): Partial<PersistedUIState> | null {
  const clean = raw.replace(/^#/, "");
  if (!clean) return null;
  if (clean.startsWith("settings")) {
    const parts = clean.split("/");
    const tab = VALID_SETTINGS_TABS.includes(parts[1] as SettingsTab)
      ? (parts[1] as SettingsTab)
      : "appearance";
    return { mode: "settings", settingsTab: tab };
  }
  if (clean === "search") {
    return { mode: "search" };
  }
  if (clean.startsWith("tasks")) {
    const parts = clean.split("/");
    const layout: TasksLayoutMode = parts[1] === "kanban" ? "kanban" : "list";
    if (parts[2] === "project" && parts[3]) {
      return { mode: "tasks", tasksLayout: layout, tasksNav: { kind: "project", projectId: Number(parts[3]) } };
    }
    if (parts[2] === "label" && parts[3]) {
      return { mode: "tasks", tasksLayout: layout, tasksNav: { kind: "label", labelId: Number(parts[3]) } };
    }
    if (parts[2] === "smart" && parts[3]) {
      return { mode: "tasks", tasksLayout: layout, tasksNav: { kind: "smart", key: parts[3] as SmartListKey } };
    }
    return { mode: "tasks", tasksLayout: layout };
  }
  if (clean.startsWith("calendar/")) {
    const v = clean.split("/")[1];
    if (
      v === "timeGridDay" ||
      v === "timeGrid3Day" ||
      v === "timeGridWeek" ||
      v === "dayGridMonth" ||
      v === "agenda"
    ) {
      return { mode: "calendar", view: v };
    }
  }
  return null;
}

function loadInitialUIState(): PersistedUIState {
  const isMobileInit = typeof window !== "undefined" && window.innerWidth <= 768;
  const fallback: PersistedUIState = {
    mode: "calendar",
    view: isMobileInit ? "timeGridDay" : "timeGridWeek",
    tasksLayout: "list",
    tasksNav: { kind: "smart", key: "all" },
    settingsTab: "appearance",
  };
  try {
    const fromHash = parseUIHash(window.location.hash);
    if (fromHash) {
      const merged = { ...fallback, ...fromHash };
      if (isMobileInit && merged.view === "timeGridWeek") {
        merged.view = "timeGridDay";
      }
      return merged;
    }
    const stored = localStorage.getItem(NAV_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<PersistedUIState>;
      const merged = { ...fallback, ...parsed };
      if (isMobileInit && merged.view === "timeGridWeek") {
        merged.view = "timeGridDay";
      }
      return merged;
    }
  } catch {
    // ignore invalid hash/storage
  }
  return fallback;
}

export function App() {
  const initialUI = useMemo(() => loadInitialUIState(), []);
  const initialSnapshot = useMemo(() => loadSnapshot(), []);
  const calendarRef = useRef<FullCalendar>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [needsServerSetup, setNeedsServerSetup] = useState(false);
  const [showOnboardingLocalConfirm, setShowOnboardingLocalConfirm] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatusSnapshot | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>(
    initialUI.settingsTab || "appearance",
  );
  const [sharedCalendarIds, setSharedCalendarIds] = useState<Set<string>>(() => new Set());
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [scheduleTargetTask, setScheduleTargetTask] = useState<TaskItem | null>(null);
  const eventsReqSeqRef = useRef(0);
  const tasksReqSeqRef = useRef(0);
  const pendingDeletedEventKeysRef = useRef<Set<string>>(new Set());
  const pendingDeletedTaskIdsRef = useRef<Set<number>>(new Set());
  const eventCalendarMapRef = useRef<Map<string, string>>(new Map());

  const [mode, setMode] = useState<AppMode>(initialUI.mode);
  const lastWorkspaceModeRef = useRef<"calendar" | "tasks">(
    initialUI.mode === "tasks" ? "tasks" : "calendar",
  );
  const [view, setView] = useState<CalendarViewMode>(initialUI.view);
  const [tasksLayout, setTasksLayout] = useState<TasksLayoutMode>(initialUI.tasksLayout);
  const [tasksNav, setTasksNav] = useState<TasksNavState>(initialUI.tasksNav);

  const [settings, setSettings] = useState<UISettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...(initialSnapshot?.settings || {}),
  }));
  const [calendars, setCalendars] = useState<CalendarInfo[]>(
    () => initialSnapshot?.calendars || [],
  );
  const [projects, setProjects] = useState<ProjectInfo[]>(
    () => initialSnapshot?.projects || [],
  );
  const [labels, setLabels] = useState<LabelItem[]>(() => initialSnapshot?.labels || []);
  const [allTasks, setAllTasks] = useState<TaskItem[]>(() => initialSnapshot?.tasks || []);
  const [events, setEvents] = useState<CalendarEventItem[]>(
    () => initialSnapshot?.events || [],
  );

  const [rangeTitle, setRangeTitle] = useState("Cadence");
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"calendar" | "tasks">(
    initialUI.mode === "tasks" ? "tasks" : "calendar",
  );
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [showDone, setShowDone] = useState(false);

  const [drawer, setDrawer] = useState<DrawerSelection | null>(null);
  const [showCommand, setShowCommand] = useState(false);
  const [showShares, setShowShares] = useState(false);
  const [showExternalCals, setShowExternalCals] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddKind, setQuickAddKind] = useState<QuickAddKind>("task");
  const [toast, setToast] = useState<{ msg: string; undoId?: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [manualSyncing, setManualSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [draggingTask, setDraggingTask] = useState<TaskItem | null>(null);
  const [draggingEvent, setDraggingEvent] = useState<CalendarEventItem | null>(null);
  const pendingSoftDeletesRef = useRef<Map<string, { timer: number; commit: () => void }>>(new Map());

  const [contextMenu, setContextMenu] = useState<
    | { kind: "event"; event: CalendarEventItem; x: number; y: number }
    | { kind: "task"; task: TaskItem; x: number; y: number }
    | { kind: "slot"; x: number; y: number; startIso?: string }
    | { kind: "calendar"; calendar: CalendarInfo; x: number; y: number }
    | { kind: "project"; project: ProjectInfo; x: number; y: number }
    | { kind: "label"; label: LabelItem; x: number; y: number }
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

  // Persist current view to URL hash + localStorage (including #settings/<tab> & #search)
  useEffect(() => {
    if (mode === "calendar" || mode === "tasks") {
      lastWorkspaceModeRef.current = mode;
    }
    const persistedMode: AppMode =
      mode === "calendar" || mode === "tasks" ? mode : lastWorkspaceModeRef.current;
    const state: PersistedUIState = {
      mode: persistedMode,
      view,
      tasksLayout,
      tasksNav,
      settingsTab: settingsInitialTab,
    };
    try {
      localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify(state));
      let targetHash = "";
      if (mode === "calendar") {
        targetHash = `#calendar/${view}`;
      } else if (mode === "tasks") {
        const navSeg =
          tasksNav.kind === "project"
            ? `project/${tasksNav.projectId}`
            : tasksNav.kind === "label"
              ? `label/${tasksNav.labelId}`
              : `smart/${tasksNav.key}`;
        targetHash = `#tasks/${tasksLayout}/${navSeg}`;
      } else if (mode === "settings") {
        targetHash = `#settings/${settingsInitialTab}`;
      } else if (mode === "search") {
        targetHash = "#search";
      }
      if (targetHash && window.location.hash !== targetHash) {
        window.history.replaceState(null, "", targetHash);
      }
    } catch {
      // ignore storage/history errors
    }
  }, [mode, view, tasksLayout, tasksNav, settingsInitialTab]);

  // Keep state synchronized when URL hash changes directly
  useEffect(() => {
    function onHashChange() {
      const parsed = parseUIHash(window.location.hash);
      if (!parsed) return;
      if (parsed.settingsTab) setSettingsInitialTab(parsed.settingsTab);
      if (parsed.view) setView(parsed.view);
      if (parsed.tasksLayout) setTasksLayout(parsed.tasksLayout);
      if (parsed.tasksNav) setTasksNav(parsed.tasksNav);
      if (parsed.mode) {
        setMode(parsed.mode);
        if (parsed.mode === "calendar" || parsed.mode === "tasks") {
          setMobileTab(parsed.mode);
        }
      }
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const notify = useCallback((msg: string, undoId?: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ msg, undoId });
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, undoId ? 6000 : 2600);
  }, []);

  const undoHistory = useUndoHistory(authenticated, (m) => notify(m));

  // Flush any pending soft-deletes if user closes the tab/window inside the 6s grace window
  useEffect(() => {
    const refMap = pendingSoftDeletesRef.current;
    function flushPending() {
      for (const item of refMap.values()) {
        window.clearTimeout(item.timer);
        item.commit();
      }
      refMap.clear();
    }
    window.addEventListener("beforeunload", flushPending);
    return () => {
      window.removeEventListener("beforeunload", flushPending);
    };
  }, []);

  useEffect(() => {
    applyThemeSettings(settings);
  }, [settings]);

  useEffect(() => {
    async function checkSession() {
      if (isTauriRuntime()) {
        try {
          const store = await desktop.listProfiles();
          if (!store.active_profile_id || store.profiles.length === 0) {
            setNeedsServerSetup(true);
            setAuthenticated(false);
            return;
          }
          setNeedsServerSetup(false);
          const st = await desktop.getSyncStatus();
          setSyncStatus(st);
          const res = await api.session();
          setAuthenticated(res.authenticated);
        } catch (err) {
          // If server is unreachable offline, open workspace from cached SQLite immediately!
          if (err instanceof ApiError && err.offline) {
            setAuthenticated(true);
          } else {
            setAuthenticated(false);
          }
        } finally {
          setAuthChecked(true);
        }
        return;
      }

      api
        .session()
        .then((res) => setAuthenticated(res.authenticated))
        .catch(() => setAuthenticated(false))
        .finally(() => setAuthChecked(true));
    }
    void checkSession();
  }, []);

  const refreshEvents = useCallback(
    async (startIso?: string, endIso?: string, cleanup = false) => {
      const targetStart = startIso || range?.start;
      const targetEnd = endIso || range?.end;
      if (!targetStart || !targetEnd) return;
      const reqId = ++eventsReqSeqRef.current;
      try {
        const raw = await api.listEvents(targetStart, targetEnd, undefined, cleanup);
        if (reqId !== eventsReqSeqRef.current) return;
        const hiddenKeys = pendingDeletedEventKeysRef.current;
        const data = raw.filter(
          (ev) => !hiddenKeys.has(`all:${ev.uid}`) && !hiddenKeys.has(`occ:${ev.uid}:${ev.start}`),
        );
        for (const ev of data) {
          eventCalendarMapRef.current.set(ev.uid, ev.calendar_id);
        }
        setEvents(data);
        saveSnapshot({ events: data, range: { start: targetStart, end: targetEnd } });
      } catch (err) {
        if (reqId === eventsReqSeqRef.current) {
          notify(err instanceof Error ? err.message : "Failed to load events");
        }
      }
    },
    [range, notify],
  );

  const refreshTasks = useCallback(async () => {
    const reqId = ++tasksReqSeqRef.current;
    try {
      const [rawTasks, projData, lblData] = await Promise.all([
        api.listTasks(null, true),
        api.listProjects(),
        api.listLabels(),
      ]);
      if (reqId !== tasksReqSeqRef.current) return;
      const hiddenIds = pendingDeletedTaskIdsRef.current;
      const taskData = rawTasks.filter((t) => !hiddenIds.has(t.id));
      setAllTasks(taskData);
      setProjects(projData);
      setLabels(lblData);
      saveSnapshot({ tasks: taskData, projects: projData, labels: lblData });
    } catch (err) {
      if (reqId === tasksReqSeqRef.current) {
        notify(err instanceof Error ? err.message : "Failed to load tasks");
      }
    }
  }, [notify]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const [s, cals, shares] = await Promise.all([
        api.getSettings(),
        api.listCalendars(),
        api.listShares().catch(() => []),
      ]);
      setSettings((prev) => ({ ...prev, ...s }));
      setCalendars(cals);
      const sharedSet = new Set<string>();
      for (const feed of shares) {
        if (!feed.enabled) continue;
        for (const entry of feed.calendars) sharedSet.add(entry.calendar_id);
      }
      setSharedCalendarIds(sharedSet);
      saveSnapshot({ settings: s, calendars: cals });
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load workspace");
    }
  }, [notify]);

  useWebNotifications(authenticated, settings, events, allTasks);

  useEffect(() => {
    if (!authenticated) return;
    void refreshBootstrap();
    void refreshTasks();
  }, [authenticated, refreshBootstrap, refreshTasks]);

  // Unified background pull loop honoring settings.sync_interval_seconds (0 = manual only)
  useEffect(() => {
    if (!authenticated) return;
    const secs = settings.sync_interval_seconds ?? 45;
    if (secs <= 0) return;

    const runPull = () => {
      if (document.hidden) return;
      if (isTauriRuntime() && syncStatus && !syncStatus.online) return;
      void Promise.all([refreshBootstrap(), refreshTasks(), refreshEvents(undefined, undefined, false)]).then(
        () => setLastSyncedAt(Date.now()),
      );
    };

    const intervalId = window.setInterval(runPull, secs * 1000);
    const onVisibility = () => {
      if (!document.hidden) runPull();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    authenticated,
    settings.sync_interval_seconds,
    syncStatus,
    refreshBootstrap,
    refreshTasks,
    refreshEvents,
  ]);

  const handleManualSync = useCallback(async () => {
    if (manualSyncing) return;
    setManualSyncing(true);
    try {
      if (isTauriRuntime()) desktop.triggerSync();
      const stats = await api.forceSync();
      await Promise.all([refreshBootstrap(), refreshTasks(), refreshEvents(undefined, undefined, false)]);
      setLastSyncedAt(Date.now());
      const pruned = stats.links_pruned + stats.task_links_pruned;
      notify(
        pruned > 0
          ? `Synced (${pruned} stale link${pruned === 1 ? "" : "s"} pruned)`
          : `Synced in ${stats.duration_ms}ms`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setManualSyncing(false);
    }
  }, [manualSyncing, refreshBootstrap, refreshTasks, refreshEvents, notify]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unsubs: (() => void)[] = [];
    void listenDesktop<SyncStatusSnapshot>("sync:status", (st) => setSyncStatus(st)).then((u) => unsubs.push(u));
    void listenDesktop<number>("sync:replayed", (count) => {
      if (count > 0) {
        notify(`Synced ${count} offline change${count === 1 ? "" : "s"}`);
        void refreshBootstrap();
        void refreshTasks();
        void refreshEvents();
      }
    }).then((u) => unsubs.push(u));
    void listenDesktop("profile:changed", () => {
      setNeedsServerSetup(false);
      void api
        .session()
        .then((r) => setAuthenticated(r.authenticated))
        .catch((err) => {
          if (err instanceof ApiError && err.offline) setAuthenticated(true);
          else setAuthenticated(false);
        });
      void refreshBootstrap();
      void refreshTasks();
      void refreshEvents();
    }).then((u) => unsubs.push(u));
    void listenDesktop("tray:sync-now", () => {
      void desktop.triggerSync();
      void refreshBootstrap();
      void refreshTasks();
      void refreshEvents();
    }).then((u) => unsubs.push(u));
    void listenDesktop("tray:open-settings", () => {
      setSettingsInitialTab("desktop");
      setMode("settings");
    }).then((u) => unsubs.push(u));
    return () => {
      for (const u of unsubs) u();
    };
  }, [notify, refreshBootstrap, refreshTasks, refreshEvents]);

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
    const fcTarget = next === "agenda" ? "dayGridMonth" : next;
    requestAnimationFrame(() => {
      calendarRef.current?.getApi().changeView(fcTarget);
      calendarRef.current?.getApi().updateSize();
    });
  }, []);

  // Ensure FullCalendar recalculates dimensions whenever returning to Calendar mode
  useEffect(() => {
    if (mode !== "calendar") return;
    const id = requestAnimationFrame(() => {
      const apiRef = calendarRef.current?.getApi();
      if (apiRef && typeof window !== "undefined" && window.innerWidth <= 768 && view === "timeGridWeek") {
        setView("timeGridDay");
        apiRef.changeView("timeGridDay");
      }
      apiRef?.updateSize();
    });
    return () => cancelAnimationFrame(id);
  }, [mode, view]);

  const updateSettings = useCallback(
    async (updates: Partial<UISettings>) => {
      let prevSettings: UISettings | null = null;
      setSettings((prev) => {
        prevSettings = prev;
        const next = { ...prev, ...updates };
        saveSnapshot({ settings: next });
        return next;
      });
      try {
        const saved = await api.updateSettings(updates);
        setSettings(saved);
        saveSnapshot({ settings: saved });
        if (isTauriRuntime() && updates.sync_interval_seconds !== undefined) {
          void desktop
            .getSettings()
            .then((ds) => desktop.saveSettings({ ...ds, sync_interval_seconds: saved.sync_interval_seconds }))
            .catch(() => {});
        }
      } catch (err) {
        if (prevSettings) setSettings(prevSettings);
        notify(err instanceof Error ? err.message : "Failed to save settings");
      }
    },
    [notify],
  );

  const openNewEventNow = useCallback(() => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    const durMin = settings.default_event_duration || 60;
    const end = new Date(start.getTime() + durMin * 60 * 1000);
    setDrawer({ kind: "new-event", start: start.toISOString(), end: end.toISOString(), allDay: false });
  }, [settings.default_event_duration]);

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
        setMobileNavOpen(false);
        setShowCommand(false);
        setShowShortcuts(false);
        setScheduleTargetTask(null);
        setMode((cur) => (cur === "settings" ? lastWorkspaceModeRef.current : cur));
        setShowShares(false);
        setShowExternalCals(false);
        setPendingScope(null);
        setPendingDelete(null);
        setDrawer(null);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "1") {
        setMode("calendar");
        setMobileTab("calendar");
      } else if (k === "2") {
        setMode("tasks");
        setMobileTab("tasks");
      } else if (k === "d") changeView("timeGridDay");
      else if (k === "3") changeView("timeGrid3Day");
      else if (k === "w") changeView("timeGridWeek");
      else if (k === "m") changeView("dayGridMonth");
      else if (k === "a") changeView("agenda");
      else if (k === "t") calendarRef.current?.getApi().today();
      else if (k === "n") openNewEventNow();
      else if (e.key === "[") calendarRef.current?.getApi().prev();
      else if (e.key === "]") calendarRef.current?.getApi().next();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authenticated, changeView, openNewEventNow]);

  const optimisticPatchTask = useCallback(
    async (
      taskId: number,
      patch: Partial<TaskItem>,
      request: () => Promise<unknown>,
      successMsg?: string,
    ) => {
      const prevTasks = allTasks;
      setAllTasks((cur) => {
        const next = cur.map((t) => (t.id === taskId ? { ...t, ...patch } : t));
        saveSnapshot({ tasks: next });
        return next;
      });
      if (successMsg) notify(successMsg);
      try {
        await request();
      } catch (err) {
        setAllTasks(prevTasks);
        saveSnapshot({ tasks: prevTasks });
        notify(err instanceof Error ? err.message : "Action failed — reverted");
      }
    },
    [allTasks, notify],
  );

  if (!authChecked) return null;
  if (needsServerSetup && isTauriRuntime()) {
    return (
      <>
        <ServerOnboarding
          onConnected={() => {
            setNeedsServerSetup(false);
            void api
              .session()
              .then((r) => setAuthenticated(r.authenticated))
              .catch(() => setAuthenticated(false));
          }}
          onOpenLocalSetup={() => setShowOnboardingLocalConfirm(true)}
        />
        {showOnboardingLocalConfirm && (
          <Suspense fallback={null}>
            <LocalBackendConfirmModal
              notify={notify}
              onClose={() => setShowOnboardingLocalConfirm(false)}
              onInstalled={() => {
                setShowOnboardingLocalConfirm(false);
                void desktop
                  .startLocalBackend()
                  .then(() => {
                    setNeedsServerSetup(false);
                    setAuthenticated(true);
                  })
                  .catch((err) => notify(err instanceof Error ? err.message : "Failed to start local backend"));
              }}
            />
          </Suspense>
        )}
      </>
    );
  }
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

  async function handleQuickAddTask(
    title: string,
    parsed?: {
      due_date?: string | null;
      priority?: number;
      project_id?: number | null;
      is_favorite?: boolean;
      estimate_minutes?: number | null;
      label_ids?: number[];
    },
  ) {
    const tempId = -Date.now();
    const targetProject =
      parsed?.project_id ?? selectedProjectId ?? settings.default_project_id ?? projects[0]?.id ?? 1;
    const lblItems = parsed?.label_ids
      ? labels.filter((l) => parsed.label_ids!.includes(l.id))
      : [];
    const tempTask: TaskItem = {
      id: tempId,
      title,
      description: null,
      done: false,
      project_id: targetProject,
      priority: parsed?.priority ?? 0,
      due_date: parsed?.due_date ?? null,
      hex_color: null,
      is_favorite: Boolean(parsed?.is_favorite),
      repeat_after: 0,
      repeat_mode: 0,
      bucket_id: 0,
      estimate_minutes: parsed?.estimate_minutes ?? null,
      parent_task_id: null,
      parent_task_title: null,
      created: new Date().toISOString(),
      labels: lblItems.map((l) => l.title),
      label_items: lblItems,
      subtasks: [],
      linked_events: [],
    };
    setAllTasks((cur) => [tempTask, ...cur]);
    notify("Task added");
    try {
      const created = await api.createTask({
        title,
        project_id: parsed?.project_id ?? selectedProjectId ?? settings.default_project_id ?? undefined,
        due_date: parsed?.due_date ?? null,
        priority: parsed?.priority,
        is_favorite: parsed?.is_favorite,
        estimate_minutes: parsed?.estimate_minutes ?? null,
        label_ids: parsed?.label_ids,
      });
      setAllTasks((cur) => {
        const next = cur.map((t) => (t.id === tempId ? created : t));
        saveSnapshot({ tasks: next });
        return next;
      });
    } catch (err) {
      setAllTasks((cur) => cur.filter((t) => t.id !== tempId));
      notify(err instanceof Error ? err.message : "Failed to add task");
    }
  }

  async function handleToggleTaskDone(task: TaskItem) {
    const prevDone = task.done;
    const prevDue = task.due_date;
    const nextDone = !prevDone;
    const isRecurring = task.repeat_after > 0 || task.repeat_mode > 0;
    const applyLocalDone = (doneVal: boolean, dueOverride?: string | null) => {
      setAllTasks((cur) => {
        const next = cur.map((t) =>
          t.id === task.id
            ? { ...t, done: doneVal, ...(dueOverride !== undefined ? { due_date: dueOverride } : {}) }
            : t,
        );
        saveSnapshot({ tasks: next });
        return next;
      });
      if (task.linked_events.length > 0) {
        setEvents((cur) =>
          cur.map((ev) => {
            if (!ev.linked_tasks.some((lt) => lt.task_id === task.id)) return ev;
            const updatedLinked = ev.linked_tasks.map((lt) =>
              lt.task_id === task.id ? { ...lt, done: doneVal } : lt,
            );
            const doneCount = updatedLinked.filter((lt) => lt.done).length;
            const completion_state =
              doneCount === 0
                ? "open"
                : doneCount === updatedLinked.length
                  ? "all_done"
                  : "partial";
            return { ...ev, linked_tasks: updatedLinked, linked_done_count: doneCount, completion_state };
          }),
        );
      }
    };

    if (!isRecurring) applyLocalDone(nextDone);
    const prevTasks = allTasks;
    const prevEvents = events;
    try {
      const updated = await api.completeTask(task.id, nextDone);
      setAllTasks((cur) => {
        const next = cur.map((t) => (t.id === task.id ? updated : t));
        saveSnapshot({ tasks: next });
        return next;
      });
      if (isRecurring && nextDone && !updated.done && updated.due_date) {
        notify(`Advanced to next occurrence (${updated.due_date.slice(0, 10)})`);
      } else {
        applyLocalDone(updated.done, updated.due_date);
      }
      undoHistory.push({
        label: nextDone ? `Complete "${task.title}"` : `Reopen "${task.title}"`,
        undo: async () => {
          await api.updateTask(task.id, {
            done: prevDone,
            due_date: prevDue ?? "",
          });
          await refreshTasks();
        },
        redo: async () => {
          const redone = await api.completeTask(task.id, nextDone);
          setAllTasks((cur) => cur.map((t) => (t.id === task.id ? redone : t)));
        },
      });
    } catch (err) {
      setAllTasks(prevTasks);
      setEvents(prevEvents);
      notify(err instanceof Error ? err.message : "Failed to update task");
    }
  }

  async function handleToggleFavorite(task: TaskItem) {
    const prevFav = task.is_favorite;
    const nextFav = !prevFav;
    await optimisticPatchTask(
      task.id,
      { is_favorite: nextFav },
      () => api.updateTask(task.id, { is_favorite: nextFav }),
    );
    undoHistory.push({
      label: nextFav ? `Favorite "${task.title}"` : `Unfavorite "${task.title}"`,
      undo: async () => {
        setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, is_favorite: prevFav } : t)));
        await api.updateTask(task.id, { is_favorite: prevFav });
      },
      redo: async () => {
        setAllTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, is_favorite: nextFav } : t)));
        await api.updateTask(task.id, { is_favorite: nextFav });
      },
    });
  }

  async function handleSetTaskParent(task: TaskItem, newParentId: number | null) {
    const oldParentId = task.parent_task_id ?? null;
    if (oldParentId === newParentId) return;
    const prevTasks = allTasks;
    const prevDrawer = drawer;
    const newParent =
      newParentId !== null ? allTasks.find((t) => t.id === newParentId) : undefined;

    const applyParent = (targetParentId: number | null) => {
      const next = reparentTaskList(allTasks, task.id, targetParentId);
      setAllTasks((cur) => {
        const updated = reparentTaskList(cur, task.id, targetParentId);
        saveSnapshot({ tasks: updated });
        return updated;
      });
      const updatedTask = next.find((t) => t.id === task.id);
      if (updatedTask) {
        setDrawer((curDrawer) =>
          curDrawer?.kind === "task" && curDrawer.task.id === task.id
            ? { kind: "task", task: updatedTask }
            : curDrawer,
        );
      }
    };

    applyParent(newParentId);
    try {
      await api.setTaskParent(task.id, newParentId);
      const undoId = undoHistory.push({
        label: newParent
          ? `Nest "${task.title}" under "${newParent.title}"`
          : `Unnest "${task.title}"`,
        undo: async () => {
          applyParent(oldParentId);
          await api.setTaskParent(task.id, oldParentId);
        },
        redo: async () => {
          applyParent(newParentId);
          await api.setTaskParent(task.id, newParentId);
        },
      });
      if (newParent) {
        const flatHint =
          settings.task_view_mode === "flat" ? " (switch to Tree to indent)" : "";
        notify(`Nested under "${newParent.title}"${flatHint}`, undoId);
      } else {
        notify(`Moved "${task.title}" to top-level`, undoId);
      }
    } catch (err) {
      setAllTasks(prevTasks);
      saveSnapshot({ tasks: prevTasks });
      setDrawer(prevDrawer);
      notify(err instanceof Error ? err.message : "Failed to update parent task");
    }
  }

  async function handleExternalTaskDrop(taskId: number, startIso: string) {
    const task = allTasks.find((t) => t.id === taskId);
    const duration =
      task?.estimate_minutes && task.estimate_minutes > 0
        ? task.estimate_minutes
        : settings.default_event_duration || 60;
    const defaultCal = settings.default_calendar_id || calendars[0]?.id || null;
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
    setScheduleTargetTask(task);
  }

  function handleJumpToLinkedEvent(linked: LinkedEventSummary) {
    setMode("calendar");
    setMobileTab("calendar");
    if (linked.start) {
      calendarRef.current?.getApi().gotoDate(linked.start);
    }
    const existing = events.find((e) => e.uid === linked.event_uid);
    if (existing) setDrawer({ kind: "event", event: existing });
  }

  async function handleSaveEvent(
    ev: CalendarEventItem,
    updates: Parameters<typeof api.updateEvent>[1],
  ) {
    const execute = async (scope: RecurrenceScope) => {
      const prevEvents = events;
      setDrawer(null);
      const targetOcc = ev.occurrence_start || ev.start;
      setEvents((cur) => {
        const next = cur.map((item) => {
          if (item.uid !== ev.uid) return item;
          const itemOcc = item.occurrence_start || item.start;
          const matches =
            scope === "all"
              ? true
              : scope === "single"
                ? itemOcc === targetOcc
                : itemOcc >= targetOcc;
          if (!matches) return item;
          return {
            ...item,
            calendar_id: updates.target_calendar_id ?? item.calendar_id,
            title: updates.title ?? item.title,
            start: updates.start_datetime ?? item.start,
            end: updates.end_datetime ?? item.end,
            all_day: updates.all_day ?? item.all_day,
            color_hex: updates.color_hex ?? item.color_hex,
            description: updates.description ?? item.description,
            location: updates.location ?? item.location,
            notes_md: updates.notes_md ?? item.notes_md,
            reminder_minutes: updates.reminder_minutes ?? item.reminder_minutes,
            rrule: updates.rrule ?? item.rrule,
            is_recurring: updates.rrule !== undefined ? Boolean(updates.rrule) : item.is_recurring,
          };
        });
        saveSnapshot({ events: next });
        return next;
      });
      notify("Event updated");
      try {
        const res = await api.updateEvent(ev.uid, {
          ...updates,
          calendar_id: eventCalendarMapRef.current.get(ev.uid) || ev.calendar_id,
          scope,
          occurrence_start: targetOcc,
        });
        if (res.calendar_id) eventCalendarMapRef.current.set(res.uid, res.calendar_id);
        if (scope !== "all" || updates.rrule !== undefined || updates.target_calendar_id) {
          await refreshEvents();
        }
      } catch (err) {
        setEvents(prevEvents);
        notify(err instanceof Error ? err.message : "Failed to update event");
      }
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Edit", run: execute });
    } else {
      await execute("all");
    }
  }

  function handleMoveOrResize(ev: CalendarEventItem, newStart: string, newEnd: string) {
    const oldStart = ev.start;
    const oldEnd = ev.end;
    const execute = async (scope: RecurrenceScope) => {
      const prevEvents = events;
      if (scope === "all") {
        setEvents((cur) => {
          const next = cur.map((item) =>
            item.uid === ev.uid ? { ...item, start: newStart, end: newEnd } : item,
          );
          saveSnapshot({ events: next });
          return next;
        });
      }
      try {
        await api.updateEvent(ev.uid, {
          calendar_id: ev.calendar_id,
          scope,
          occurrence_start: ev.occurrence_start || ev.start,
          start_datetime: newStart,
          end_datetime: newEnd,
        });
        if (scope === "all") {
          const undoId = undoHistory.push({
            label: `Move "${ev.title}"`,
            undo: async () => {
              setEvents((cur) =>
                cur.map((item) =>
                  item.uid === ev.uid ? { ...item, start: oldStart, end: oldEnd } : item,
                ),
              );
              await api.updateEvent(ev.uid, {
                calendar_id: ev.calendar_id,
                scope: "all",
                start_datetime: oldStart,
                end_datetime: oldEnd,
              });
            },
            redo: async () => {
              setEvents((cur) =>
                cur.map((item) =>
                  item.uid === ev.uid ? { ...item, start: newStart, end: newEnd } : item,
                ),
              );
              await api.updateEvent(ev.uid, {
                calendar_id: ev.calendar_id,
                scope: "all",
                start_datetime: newStart,
                end_datetime: newEnd,
              });
            },
          });
          notify("Event rescheduled", undoId);
        } else {
          await refreshEvents();
          notify("Event rescheduled");
        }
      } catch (err) {
        setEvents(prevEvents);
        notify(err instanceof Error ? err.message : "Failed to move event");
      }
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Move", run: execute });
    } else {
      void execute("all");
    }
  }

  function softDeleteEvent(ev: CalendarEventItem, scope: RecurrenceScope) {
    const key = `ev:${ev.uid}:${scope}:${ev.start}`;
    const hiddenKey = scope === "all" ? `all:${ev.uid}` : `occ:${ev.uid}:${ev.start}`;
    let committed = false;
    let activeUid = ev.uid;
    let activeCalId = eventCalendarMapRef.current.get(ev.uid) || ev.calendar_id;
    setDrawer(null);
    pendingDeletedEventKeysRef.current.add(hiddenKey);
    setEvents((cur) => {
      const next = cur.filter((item) =>
        scope === "all"
          ? item.uid !== ev.uid
          : !(item.uid === ev.uid && item.start === ev.start),
      );
      saveSnapshot({ events: next });
      return next;
    });

    const commit = () => {
      if (committed) return;
      committed = true;
      pendingSoftDeletesRef.current.delete(key);
      const calId = eventCalendarMapRef.current.get(activeUid) || activeCalId;
      void api
        .deleteEvent(activeUid, {
          calendar_id: calId,
          scope,
          occurrence_start: ev.occurrence_start || ev.start,
        })
        .then(() => {
          pendingDeletedEventKeysRef.current.delete(hiddenKey);
          if (scope !== "all") return refreshEvents();
          return undefined;
        })
        .catch((err) => {
          pendingDeletedEventKeysRef.current.delete(hiddenKey);
          if (err instanceof ApiError && err.status === 404) return;
          setEvents((cur) => [...cur, ev]);
          notify(err instanceof Error ? err.message : "Failed to delete event");
        });
    };

    const timer = window.setTimeout(commit, 6000);
    pendingSoftDeletesRef.current.set(key, { timer, commit });

    const undoId = undoHistory.push({
      label: `Delete "${ev.title}"`,
      undo: async () => {
        pendingDeletedEventKeysRef.current.delete(hiddenKey);
        if (!committed) {
          window.clearTimeout(timer);
          pendingSoftDeletesRef.current.delete(key);
          setEvents((cur) => {
            const next = [...cur, ev];
            saveSnapshot({ events: next });
            return next;
          });
          return;
        }
        const created = await api.createEvent({
          title: ev.title,
          start_datetime: ev.start,
          end_datetime: ev.end,
          calendar_id: eventCalendarMapRef.current.get(activeUid) || activeCalId,
          all_day: ev.all_day,
          rrule: ev.rrule,
          color_hex: ev.color_hex,
          description: ev.description,
          location: ev.location,
          timezone: ev.timezone || settings.timezone,
          reminder_minutes: ev.reminder_minutes,
        });
        activeUid = created.uid;
        activeCalId = created.calendar_id;
        eventCalendarMapRef.current.set(activeUid, activeCalId);
        await refreshEvents();
      },
      redo: async () => {
        const calId = eventCalendarMapRef.current.get(activeUid) || activeCalId;
        setEvents((cur) => cur.filter((item) => item.uid !== activeUid));
        try {
          await api.deleteEvent(activeUid, { calendar_id: calId, scope: "all" });
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) return;
          throw err;
        }
      },
    });
    notify(`Deleted "${ev.title}"`, undoId);
  }

  function handleRequestDeleteEvent(ev: CalendarEventItem) {
    const proceedWithScope = (scope: RecurrenceScope) => {
      if (ev.linked_total_count > 0 && scope === "all") {
        setPendingDelete({ kind: "event", event: ev, scope });
      } else {
        softDeleteEvent(ev, scope);
      }
    };
    if (ev.is_recurring) {
      setPendingScope({ actionLabel: "Delete", run: async (s) => proceedWithScope(s) });
    } else {
      proceedWithScope("all");
    }
  }

  function softDeleteTask(task: TaskItem) {
    const key = `task:${task.id}`;
    let committed = false;
    let activeId = task.id;
    setDrawer(null);
    pendingDeletedTaskIdsRef.current.add(task.id);
    setAllTasks((cur) => {
      const next = cur.filter((t) => t.id !== task.id);
      saveSnapshot({ tasks: next });
      return next;
    });

    const commit = () => {
      if (committed) return;
      committed = true;
      pendingSoftDeletesRef.current.delete(key);
      void api
        .deleteTask(task.id, false)
        .then(() => {
          pendingDeletedTaskIdsRef.current.delete(task.id);
        })
        .catch((err) => {
          pendingDeletedTaskIdsRef.current.delete(task.id);
          if (err instanceof ApiError && err.status === 404) return;
          setAllTasks((cur) => [task, ...cur]);
          notify(err instanceof Error ? err.message : "Failed to delete task");
        });
    };

    const timer = window.setTimeout(commit, 6000);
    pendingSoftDeletesRef.current.set(key, { timer, commit });

    const undoId = undoHistory.push({
      label: `Delete "${task.title}"`,
      undo: async () => {
        pendingDeletedTaskIdsRef.current.delete(task.id);
        if (!committed) {
          window.clearTimeout(timer);
          pendingSoftDeletesRef.current.delete(key);
          setAllTasks((cur) => {
            const next = [task, ...cur];
            saveSnapshot({ tasks: next });
            return next;
          });
          return;
        }
        const recreated = await api.createTask({
          title: task.title,
          project_id: task.project_id,
          description: task.description,
          due_date: task.due_date,
          hex_color: task.hex_color,
          priority: task.priority,
          is_favorite: task.is_favorite,
          repeat_after: task.repeat_after,
          repeat_mode: task.repeat_mode,
          estimate_minutes: task.estimate_minutes,
          label_ids: task.label_items.map((l) => l.id),
          reminders: task.reminders,
        });
        activeId = recreated.id;
        setAllTasks((cur) => {
          const next = [recreated, ...cur];
          saveSnapshot({ tasks: next });
          return next;
        });
      },
      redo: async () => {
        setAllTasks((cur) => {
          const next = cur.filter((t) => t.id !== activeId);
          saveSnapshot({ tasks: next });
          return next;
        });
        try {
          await api.deleteTask(activeId, false);
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) return;
          throw err;
        }
      },
    });
    notify(`Deleted "${task.title}"`, undoId);
  }

  function handleRequestDeleteTask(task: TaskItem) {
    if (task.linked_events.length > 0) {
      setPendingDelete({ kind: "task", task });
    } else {
      softDeleteTask(task);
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

  const reducedMotionPref =
    settings.motion_mode === "full"
      ? "never"
      : settings.motion_mode === "reduced"
        ? "always"
        : "user";

  return (
    <MotionConfig reducedMotion={reducedMotionPref}>
    <div className="app-shell">
      <TopBar
        mode={mode}
        title={rangeTitle}
        view={view}
        theme={settings.theme}
        events={visibleEvents}
        onSelectEvent={(ev) => setDrawer({ kind: "event", event: ev })}
        syncStatus={isTauriRuntime() ? syncStatus : null}
        onOpenSyncSettings={() => {
          setSettingsInitialTab("desktop");
          setMode("settings");
        }}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleMobileNav={() => setMobileNavOpen((v) => !v)}
        onPrev={() => calendarRef.current?.getApi().prev()}
        onNext={() => calendarRef.current?.getApi().next()}
        onToday={() => calendarRef.current?.getApi().today()}
        onViewChange={changeView}
        onOpenCommand={() => setShowCommand(true)}
        onNewEvent={openNewEventNow}
        onToggleTheme={() =>
          void updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" })
        }
        onOpenShortcuts={() => setShowShortcuts(true)}
      />

      {mode === "calendar" && (
        <div className="mobile-view-row">
          <button
            type="button"
            className="btn btn-ghost btn-icon mobile-period-btn"
            onClick={() => calendarRef.current?.getApi().prev()}
            aria-label="Previous period"
          >
            <ChevronLeft size={17} />
          </button>
          <div className="segmented" role="tablist" aria-label="Calendar view">
            {(
              [
                ["timeGridDay", "Day"],
                ["timeGrid3Day", "3-Day"],
                ["dayGridMonth", "Month"],
                ["agenda", "Agenda"],
              ] as const
            ).map(([vKey, vLabel]) => (
              <button
                key={vKey}
                type="button"
                role="tab"
                aria-selected={view === vKey}
                className={view === vKey ? "active" : ""}
                onClick={() => changeView(vKey)}
              >
                {vLabel}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon mobile-period-btn"
            onClick={() => calendarRef.current?.getApi().next()}
            aria-label="Next period"
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}

      {mobileNavOpen && (
        <div
          className="mobile-nav-backdrop"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      <div className="workspace">
        <AppRail
          mode={mode}
          openTaskCount={openTaskCount}
          syncing={manualSyncing || Boolean(syncStatus?.syncing)}
          syncOffline={Boolean(syncStatus && !syncStatus.online)}
          syncPending={syncStatus?.pending ?? 0}
          syncTitle={
            syncStatus && !syncStatus.online
              ? `Offline (${syncStatus.pending} queued) — click to retry`
              : lastSyncedAt
                ? `Synced ${new Date(lastSyncedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} — click to sync`
                : "Sync now"
          }
          onSyncNow={() => void handleManualSync()}
          onChangeMode={(next) => {
            setMode(next);
            if (next === "calendar" || next === "tasks") setMobileTab(next);
          }}
        />

        <div
          className={`workspace-stage workspace-stage-tasks ${mode === "tasks" ? "is-active" : "is-inactive"}`}
          aria-hidden={mode !== "tasks"}
        >
          <TasksView
            tasks={allTasks}
            projects={projects}
            labels={labels}
            navMode={tasksNav}
            onChangeNavMode={setTasksNav}
            mobileNavOpen={mode === "tasks" && mobileNavOpen}
            onCloseMobileNav={() => setMobileNavOpen(false)}
            layout={tasksLayout}
            onChangeLayout={setTasksLayout}
            taskViewMode={settings.task_view_mode}
            onChangeTaskViewMode={(m) => void updateSettings({ task_view_mode: m })}
            onRefreshAll={async () => {
              await Promise.all([refreshTasks(), refreshEvents()]);
            }}
            onOptimisticTaskPatch={optimisticPatchTask}
            onOptimisticTaskCreate={(temp) => setAllTasks((cur) => [temp, ...cur])}
            onOptimisticTaskReplace={(tempId, real) =>
              setAllTasks((cur) => {
                const next = real
                  ? cur.map((t) => (t.id === tempId ? real : t))
                  : cur.filter((t) => t.id !== tempId);
                saveSnapshot({ tasks: next });
                return next;
              })
            }
            onSelectTask={(task) => setDrawer({ kind: "task", task })}
            onToggleTaskDone={handleToggleTaskDone}
            onToggleFavorite={handleToggleFavorite}
            onScheduleTask={handleScheduleTaskQuick}
            onRequestDeleteTask={handleRequestDeleteTask}
            onTaskContextMenu={(task, x, y) => setContextMenu({ kind: "task", task, x, y })}
            onProjectContextMenu={(project, x, y) =>
              setContextMenu({ kind: "project", project, x, y })
            }
            onLabelContextMenu={(label, x, y) =>
              setContextMenu({ kind: "label", label, x, y })
            }
            onTaskDragChange={setDraggingTask}
            onSetTaskParent={handleSetTaskParent}
            onMoveTaskBucket={(task, bucket, prevBucketId) => {
              undoHistory.push({
                label: `Move "${task.title}" to ${bucket.title}`,
                undo: async () => {
                  await api.updateTask(task.id, { bucket_id: prevBucketId });
                  await refreshTasks();
                },
                redo: async () => {
                  await api.updateTask(task.id, { bucket_id: bucket.id });
                  await refreshTasks();
                },
              });
            }}
            notify={notify}
          />
        </div>

        <div
          className={`workspace-stage workspace-stage-calendar ${mode === "calendar" ? "is-active" : "is-inactive"}`}
          aria-hidden={mode !== "calendar"}
        >
          <TaskSidebar
            className={`${!sidebarOpen ? "collapsed" : ""} ${mode === "calendar" && mobileNavOpen ? "mobile-drawer-open" : ""} ${mobileTab !== "tasks" ? "mobile-hidden" : ""}`}
            onCloseMobileNav={() => setMobileNavOpen(false)}
            calendars={calendars}
            hiddenCalendars={settings.hidden_calendars}
            sharedCalendarIds={sharedCalendarIds}
            labels={labels}
            onToggleCalendar={(id) => void handleToggleCalendar(id)}
            onCalendarContextMenu={(calendar, x, y) =>
              setContextMenu({ kind: "calendar", calendar, x, y })
            }
            onCreateCalendar={handleCreateCalendar}
            onUpdateCalendar={handleUpdateCalendar}
            onDeleteCalendar={handleDeleteCalendar}
            onOpenExternalCalendars={() => setShowExternalCals(true)}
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
            onTaskDragChange={setDraggingTask}
            onTaskDragDelete={handleRequestDeleteTask}
            onSetTaskParent={handleSetTaskParent}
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
            onSlotContextMenu={(x, y, startIso) =>
              setContextMenu({ kind: "slot", x, y, startIso })
            }
            onEventClick={(event) => setDrawer({ kind: "event", event })}
            onEventContextMenu={(event, x, y) => setContextMenu({ kind: "event", event, x, y })}
            onEventDrop={handleMoveOrResize}
            onEventResize={handleMoveOrResize}
            onEventDragStart={(ev) => setDraggingEvent(ev)}
            onEventDragStop={(ev, clientX, clientY) => {
              setDraggingEvent(null);
              if (isPointInDeleteZone(clientX, clientY)) {
                handleRequestDeleteEvent(ev);
              }
            }}
            onExternalTaskDrop={(taskId, startIso) => void handleExternalTaskDrop(taskId, startIso)}
            onToggleEventComplete={(ev) => {
              const nextDone = ev.completion_state !== "all_done";
              void api.completeEvent(ev.uid, nextDone).then(async () => {
                await Promise.all([refreshEvents(), refreshTasks()]);
              });
            }}
            onSwipePrev={() => calendarRef.current?.getApi().prev()}
            onSwipeNext={() => calendarRef.current?.getApi().next()}
            onQuickAddAtDate={(dateYmd) => {
              const start = new Date(`${dateYmd}T09:00:00`);
              const end = new Date(start.getTime() + (settings.default_event_duration || 60) * 60 * 1000);
              setDrawer({ kind: "new-event", start: start.toISOString(), end: end.toISOString(), allDay: false });
            }}
          />
        </div>

        {mode === "settings" && (
          <div className="workspace-stage is-active">
            <SettingsModal
              key="settings-workspace"
              settings={settings}
              calendars={calendars}
              projects={projects}
              initialTab={settingsInitialTab}
              onTabChange={setSettingsInitialTab}
              notify={notify}
              onProfileSwitched={() => {
                void refreshBootstrap();
                void refreshTasks();
                void refreshEvents();
              }}
              onUpdate={(u) => void updateSettings(u)}
              onSyncNow={handleManualSync}
              onClearCache={() => {
                clearSnapshot();
                if (isTauriRuntime()) void desktop.cacheClear();
                notify("Local cache cleared");
              }}
              onOpenShares={() => {
                setShowShares(true);
              }}
              onOpenExternalCalendars={() => {
                setShowExternalCals(true);
              }}
              onLogout={() => {
                void api.logout().then(() => {
                  clearSnapshot();
                  setMode("calendar");
                  setAuthenticated(false);
                });
              }}
              onClose={() => {
                setMode(lastWorkspaceModeRef.current);
                setSettingsInitialTab("appearance");
              }}
            />
          </div>
        )}

        {mode === "search" && (
          <div className="workspace-stage is-active">
            <CommandPalette
              variant="page"
              events={visibleEvents}
              tasks={allTasks}
              onClose={() => setMode(lastWorkspaceModeRef.current)}
              onAction={(action) => {
                if (action.type === "mode" && action.mode) {
                  setMode(action.mode);
                  if (action.mode === "calendar" || action.mode === "tasks") {
                    setMobileTab(action.mode);
                  }
                } else if (action.type === "new-event") {
                  setMode("calendar");
                  setMobileTab("calendar");
                  openNewEventNow();
                } else if (action.type === "today") {
                  setMode("calendar");
                  setMobileTab("calendar");
                  calendarRef.current?.getApi().today();
                } else if (action.type === "view" && action.view) {
                  changeView(action.view);
                } else if (action.type === "theme") {
                  void updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" });
                } else if (action.type === "shortcuts") {
                  setShowShortcuts(true);
                } else if (action.type === "logout") {
                  void api.logout().then(() => {
                    clearSnapshot();
                    setMode("calendar");
                    setAuthenticated(false);
                  });
                } else if (action.type === "select-task" && action.task) {
                  setDrawer({ kind: "task", task: action.task });
                } else if (action.type === "select-event" && action.event) {
                  setDrawer({ kind: "event", event: action.event });
                }
              }}
            />
          </div>
        )}

        <AnimatePresence initial={false}>
          {drawer && (
            <motion.div
              key="docked-inspector-shell"
              className="inspector-shell"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
            >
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
                defaultCalendarId={settings.default_calendar_id}
                onClose={() => setDrawer(null)}
                onRefreshTasks={async () => {
                  await Promise.all([refreshTasks(), refreshEvents()]);
                }}
                onCreateEvent={async (payload) => {
                  await api.createEvent({
                    ...payload,
                    calendar_id: payload.calendar_id || settings.default_calendar_id || null,
                    timezone: settings.timezone,
                    notes_md: payload.notes_md ?? null,
                  });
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
                  setDrawer(null);
                  const nextDue = updates.due_date === "" ? null : updates.due_date;
                  await optimisticPatchTask(
                    task.id,
                    {
                      title: updates.title,
                      description: updates.description || null,
                      project_id: updates.project_id,
                      priority: updates.priority,
                      due_date: nextDue,
                      hex_color: updates.hex_color || null,
                      done: updates.done,
                      is_favorite: updates.is_favorite,
                      repeat_after: updates.repeat_after,
                      repeat_mode: updates.repeat_mode,
                      estimate_minutes: updates.estimate_minutes || null,
                      reminders: updates.reminders,
                    },
                    () => api.updateTask(task.id, updates),
                    "Task saved",
                  );
                }}
                onSelectTaskById={(taskId) => {
                  const target = allTasks.find((t) => t.id === taskId);
                  if (target) setDrawer({ kind: "task", task: target });
                }}
                onSetTaskParent={handleSetTaskParent}
                onScheduleTaskQuick={handleScheduleTaskQuick}
                onRequestDeleteTask={handleRequestDeleteTask}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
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
              const targetEvent = contextMenu.event;
              const prevEvents = events;
              setEvents((cur) => {
                const next = cur.map((item) =>
                  item.uid === targetEvent.uid ? { ...item, color_hex: hex } : item,
                );
                saveSnapshot({ events: next });
                return next;
              });
              notify("Color updated");
              void api
                .updateEvent(targetEvent.uid, {
                  calendar_id: targetEvent.calendar_id,
                  color_hex: hex,
                })
                .catch((err) => {
                  setEvents(prevEvents);
                  notify(err instanceof Error ? err.message : "Failed to update color");
                });
            },
            onClear: contextMenu.event.color_hex
              ? () => {
                  const targetEvent = contextMenu.event;
                  const prevEvents = events;
                  setEvents((cur) => {
                    const next = cur.map((item) =>
                      item.uid === targetEvent.uid ? { ...item, color_hex: null } : item,
                    );
                    saveSnapshot({ events: next });
                    return next;
                  });
                  notify("Color reset");
                  void api
                    .updateEvent(targetEvent.uid, {
                      calendar_id: targetEvent.calendar_id,
                      color_hex: "",
                    })
                    .catch((err) => {
                      setEvents(prevEvents);
                      notify(err instanceof Error ? err.message : "Failed to reset color");
                    });
                }
              : undefined,
          }}
          submenuLabel="Move to calendar"
          submenuItems={calendars
            .filter((c) => c.id !== contextMenu.event.calendar_id && !c.read_only)
            .map((c) => ({
              id: `move-${c.id}`,
              label: c.name,
              onSelect: () => {
                const targetUid = contextMenu.event.uid;
                const srcCal = eventCalendarMapRef.current.get(targetUid) || contextMenu.event.calendar_id;
                void api
                  .updateEvent(targetUid, {
                    calendar_id: srcCal,
                    target_calendar_id: c.id,
                  })
                  .then(async (res) => {
                    if (res.calendar_id) eventCalendarMapRef.current.set(res.uid, res.calendar_id);
                    await refreshEvents();
                    notify(`Moved to ${c.name}`);
                  })
                  .catch((err) => {
                    notify(err instanceof Error ? err.message : "Failed to move event");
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
            ...(contextMenu.task.parent_task_id
              ? [
                  {
                    id: "unnest",
                    label: "Make top-level task",
                    onSelect: () => void handleSetTaskParent(contextMenu.task, null),
                  },
                ]
              : []),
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
              void optimisticPatchTask(
                contextMenu.task.id,
                { hex_color: hex },
                () => api.updateTask(contextMenu.task.id, { hex_color: hex }),
                "Task color updated",
              );
            },
            onClear: contextMenu.task.hex_color
              ? () => {
                  void optimisticPatchTask(
                    contextMenu.task.id,
                    { hex_color: null },
                    () => api.updateTask(contextMenu.task.id, { hex_color: "" }),
                    "Task color cleared",
                  );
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
                const t = contextMenu.task;
                const oldProjId = t.project_id;
                void optimisticPatchTask(
                  t.id,
                  { project_id: p.id },
                  () => api.updateTask(t.id, { project_id: p.id }),
                );
                const undoId = undoHistory.push({
                  label: `Move "${t.title}" to ${p.title}`,
                  undo: async () => {
                    setAllTasks((cur) => cur.map((x) => (x.id === t.id ? { ...x, project_id: oldProjId } : x)));
                    await api.updateTask(t.id, { project_id: oldProjId });
                  },
                  redo: async () => {
                    setAllTasks((cur) => cur.map((x) => (x.id === t.id ? { ...x, project_id: p.id } : x)));
                    await api.updateTask(t.id, { project_id: p.id });
                  },
                });
                notify(`Moved to ${p.title}`, undoId);
              },
            }))}
        />
      )}

      {contextMenu?.kind === "slot" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title="Calendar"
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "new-here",
              label: "New event here",
              onSelect: () => {
                const start = contextMenu.startIso
                  ? new Date(contextMenu.startIso)
                  : new Date();
                if (Number.isNaN(start.getTime())) start.setTime(Date.now());
                const end = new Date(start.getTime() + (settings.default_event_duration || 60) * 60 * 1000);
                setDrawer({ kind: "new-event", start: start.toISOString(), end: end.toISOString(), allDay: false });
              },
            },
            {
              id: "today",
              label: "Jump to Today",
              onSelect: () => calendarRef.current?.getApi().today(),
            },
            {
              id: "sync",
              label: "Sync now",
              onSelect: () => void handleManualSync(),
            },
          ]}
        />
      )}

      {contextMenu?.kind === "calendar" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.calendar.name}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "toggle-vis",
              label: settings.hidden_calendars.includes(contextMenu.calendar.id)
                ? "Show calendar"
                : "Hide calendar",
              onSelect: () => void handleToggleCalendar(contextMenu.calendar.id),
            },
            {
              id: "del-cal",
              label: "Delete calendar",
              danger: true,
              onSelect: () => void handleDeleteCalendar(contextMenu.calendar.id),
            },
          ]}
          colorRow={{
            selectedHex: contextMenu.calendar.color_hex,
            onSelect: (hex) => {
              void handleUpdateCalendar(contextMenu.calendar.id, contextMenu.calendar.name, hex);
            },
          }}
        />
      )}

      {contextMenu?.kind === "project" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.project.title}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "open-proj",
              label: "Open project",
              onSelect: () => setTasksNav({ kind: "project", projectId: contextMenu.project.id }),
            },
            ...(contextMenu.project.title.toLowerCase() !== "inbox"
              ? [
                  {
                    id: "del-proj",
                    label: "Delete project",
                    danger: true,
                    onSelect: () => {
                      const projId = contextMenu.project.id;
                      for (const [k, pending] of pendingSoftDeletesRef.current.entries()) {
                        if (k.startsWith("task:")) {
                          const tid = Number(k.slice(5));
                          if (!allTasks.some((t) => t.id === tid) && pendingDeletedTaskIdsRef.current.has(tid)) {
                            window.clearTimeout(pending.timer);
                            pendingSoftDeletesRef.current.delete(k);
                            pendingDeletedTaskIdsRef.current.delete(tid);
                          }
                        }
                      }
                      void api
                        .deleteProject(projId)
                        .then(async () => {
                          await refreshTasks();
                          notify(`Deleted project "${contextMenu.project.title}"`);
                        })
                        .catch((err) => {
                          notify(err instanceof Error ? err.message : "Failed to delete project");
                        });
                    },
                  },
                ]
              : []),
          ]}
          colorRow={{
            selectedHex: contextMenu.project.hex_color,
            onSelect: (hex) => {
              void api
                .updateProject(contextMenu.project.id, { hex_color: hex })
                .then(() => refreshTasks());
            },
          }}
        />
      )}

      {contextMenu?.kind === "label" && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.label.title}
          onClose={() => setContextMenu(null)}
          items={[
            {
              id: "filter-lbl",
              label: "Filter by label",
              onSelect: () => setTasksNav({ kind: "label", labelId: contextMenu.label.id }),
            },
            {
              id: "del-lbl",
              label: "Delete label",
              danger: true,
              onSelect: () => {
                void api.deleteLabel(contextMenu.label.id).then(async () => {
                  await refreshTasks();
                  notify(`Deleted label "${contextMenu.label.title}"`);
                });
              },
            },
          ]}
        />
      )}
      </AnimatePresence>

      {showCommand && (
        <CommandPalette
          events={visibleEvents}
          tasks={allTasks}
          onClose={() => setShowCommand(false)}
          onAction={(action) => {
            if (action.type === "mode" && action.mode) {
              setMode(action.mode);
              if (action.mode === "calendar" || action.mode === "tasks") {
                setMobileTab(action.mode);
              }
            } else if (action.type === "new-event") openNewEventNow();
            else if (action.type === "today") calendarRef.current?.getApi().today();
            else if (action.type === "view" && action.view) changeView(action.view);
            else if (action.type === "theme") {
              void updateSettings({ theme: settings.theme === "dark" ? "light" : "dark" });
            } else if (action.type === "shortcuts") {
              setShowShortcuts(true);
            } else if (action.type === "logout") {
              void api.logout().then(() => {
                clearSnapshot();
                setMode("calendar");
                setAuthenticated(false);
              });
            } else if (action.type === "select-task" && action.task) {
              setDrawer({ kind: "task", task: action.task });
            } else if (action.type === "select-event" && action.event) {
              setDrawer({ kind: "event", event: action.event });
            }
          }}
        />
      )}

      {showShares && (
        <Suspense fallback={null}>
          <ShareFeedsModal
            calendars={calendars}
            onClose={() => setShowShares(false)}
            notify={notify}
          />
        </Suspense>
      )}

      {showExternalCals && (
        <Suspense fallback={null}>
          <ExternalCalendarsModal
            calendars={calendars}
            onChanged={async () => {
              await Promise.all([refreshBootstrap(), refreshEvents()]);
            }}
            onClose={() => setShowExternalCals(false)}
            notify={notify}
          />
        </Suspense>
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
              const hiddenKey =
                target.scope === "all"
                  ? `all:${target.event.uid}`
                  : `occ:${target.event.uid}:${target.event.start}`;
              pendingDeletedEventKeysRef.current.add(hiddenKey);
              if (deleteLinked && target.scope === "all") {
                for (const lt of target.event.linked_tasks) {
                  pendingDeletedTaskIdsRef.current.add(lt.task_id);
                }
              }
              setDrawer(null);
              setEvents((cur) =>
                cur.filter((item) =>
                  target.scope === "all"
                    ? item.uid !== target.event.uid
                    : !(item.uid === target.event.uid && item.start === target.event.start),
                ),
              );
              if (deleteLinked && target.scope === "all") {
                const delIds = new Set(target.event.linked_tasks.map((lt) => lt.task_id));
                setAllTasks((cur) => cur.filter((t) => !delIds.has(t.id)));
              }
              const calId = eventCalendarMapRef.current.get(target.event.uid) || target.event.calendar_id;
              void api
                .deleteEvent(target.event.uid, {
                  calendar_id: calId,
                  scope: target.scope,
                  occurrence_start: target.event.occurrence_start || target.event.start,
                  delete_linked_tasks: deleteLinked,
                })
                .then(async () => {
                  pendingDeletedEventKeysRef.current.delete(hiddenKey);
                  if (deleteLinked) {
                    for (const lt of target.event.linked_tasks) {
                      pendingDeletedTaskIdsRef.current.delete(lt.task_id);
                    }
                  }
                  await Promise.all([refreshEvents(), refreshTasks()]);
                  notify(deleteLinked ? "Event and linked tasks deleted" : "Event deleted");
                })
                .catch(async (err) => {
                  pendingDeletedEventKeysRef.current.delete(hiddenKey);
                  for (const lt of target.event.linked_tasks) {
                    pendingDeletedTaskIdsRef.current.delete(lt.task_id);
                  }
                  await Promise.all([refreshEvents(), refreshTasks()]);
                  if (!(err instanceof ApiError && err.status === 404)) {
                    notify(err instanceof Error ? err.message : "Failed to delete event");
                  }
                });
            } else {
              const delEvKeys = deleteLinked
                ? target.task.linked_events.map((le) => `all:${le.event_uid}`)
                : [];
              const delUids = new Set(
                deleteLinked ? target.task.linked_events.map((le) => le.event_uid) : [],
              );
              pendingDeletedTaskIdsRef.current.add(target.task.id);
              for (const k of delEvKeys) pendingDeletedEventKeysRef.current.add(k);
              setDrawer(null);
              setAllTasks((cur) => cur.filter((t) => t.id !== target.task.id));
              if (delUids.size > 0) {
                setEvents((cur) => cur.filter((ev) => !delUids.has(ev.uid)));
              }
              void api
                .deleteTask(target.task.id, deleteLinked)
                .then(async () => {
                  pendingDeletedTaskIdsRef.current.delete(target.task.id);
                  for (const k of delEvKeys) pendingDeletedEventKeysRef.current.delete(k);
                  await Promise.all([refreshTasks(), refreshEvents()]);
                  notify(deleteLinked ? "Task and linked events deleted" : "Task deleted");
                })
                .catch(async (err) => {
                  pendingDeletedTaskIdsRef.current.delete(target.task.id);
                  for (const k of delEvKeys) pendingDeletedEventKeysRef.current.delete(k);
                  await Promise.all([refreshTasks(), refreshEvents()]);
                  if (!(err instanceof ApiError && err.status === 404)) {
                    notify(err instanceof Error ? err.message : "Failed to delete task");
                  }
                });
            }
          }}
          onClose={() => setPendingDelete(null)}
        />
      )}

      <QuickAddSheet
        open={quickAddOpen}
        initialKind={quickAddKind}
        calendars={calendars}
        projects={projects}
        labels={labels}
        defaultCalendarId={settings.default_calendar_id}
        defaultProjectId={settings.default_project_id}
        defaultEventDuration={settings.default_event_duration || 60}
        onClose={() => setQuickAddOpen(false)}
        onCreateTask={async (payload) => {
          const created = await api.createTask(payload);
          setAllTasks((cur) => {
            const next = [created, ...cur];
            saveSnapshot({ tasks: next });
            return next;
          });
          notify("Task added");
        }}
        onCreateEvent={async (payload) => {
          await api.createEvent({
            ...payload,
            calendar_id: payload.calendar_id || settings.default_calendar_id || null,
            timezone: settings.timezone,
          });
          await refreshEvents();
          notify("Event created");
        }}
      />

      <MobileBottomBar
        mode={mode}
        openTaskCount={openTaskCount}
        searchOpen={showCommand}
        settingsOpen={mode === "settings"}
        hideFab={Boolean(drawer || quickAddOpen || mobileNavOpen || showShares || pendingScope || pendingDelete)}
        onSelectMode={(next) => {
          setShowCommand(false);
          setMobileNavOpen(false);
          setMode(next);
          if (next === "calendar" || next === "tasks") setMobileTab(next);
        }}
        onOpenSearch={() => {
          setMobileNavOpen(false);
          setShowCommand(false);
          if (typeof window !== "undefined" && window.innerWidth <= 768) {
            setMode((cur) => (cur === "search" ? lastWorkspaceModeRef.current : "search"));
          } else {
            setShowCommand((v) => !v);
          }
        }}
        onOpenSettings={() => {
          setMobileNavOpen(false);
          setShowCommand(false);
          setMode((cur) => (cur === "settings" ? lastWorkspaceModeRef.current : "settings"));
        }}
        onAdd={() => {
          setMobileNavOpen(false);
          setQuickAddKind(mode === "calendar" ? "event" : "task");
          setQuickAddOpen(true);
        }}
      />

      {scheduleTargetTask && (
        <ScheduleTaskPopover
          task={scheduleTargetTask}
          calendars={calendars}
          settings={settings}
          onJumpToEvent={handleJumpToLinkedEvent}
          onConfirm={async (payload) => {
            await api.scheduleTask(payload);
            await Promise.all([refreshEvents(), refreshTasks()]);
            setDrawer(null);
            notify("Task scheduled");
          }}
          onClose={() => setScheduleTargetTask(null)}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}

      <DragDeleteZone
        active={Boolean(draggingTask || draggingEvent)}
        label={draggingEvent ? "Delete event" : "Delete task"}
        onDropDelete={(droppedId) => {
          if (draggingTask) {
            const target = draggingTask;
            setDraggingTask(null);
            handleRequestDeleteTask(target);
          } else if (draggingEvent) {
            const target = draggingEvent;
            setDraggingEvent(null);
            handleRequestDeleteEvent(target);
          } else if (droppedId) {
            const numeric = Number(droppedId);
            const fallbackTask = !Number.isNaN(numeric)
              ? allTasks.find((t) => t.id === numeric)
              : undefined;
            if (fallbackTask) {
              handleRequestDeleteTask(fallbackTask);
            }
          }
        }}
      />

      <AnimatePresence>
        {toast && (
          <motion.div
            key="toast-pill"
            className="toast"
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: 12, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 8, x: "-50%" }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
          >
            <span>{toast.msg}</span>
            {toast.undoId && (
              <button
                type="button"
                className="toast-undo-btn"
                onClick={() => {
                  const id = toast.undoId!;
                  setToast(null);
                  void undoHistory.undoById(id);
                }}
              >
                Undo
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </MotionConfig>
  );
}
export default App;
