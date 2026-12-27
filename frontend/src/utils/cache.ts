import type {
  CalendarEventItem,
  CalendarInfo,
  LabelItem,
  ProjectInfo,
  TaskItem,
  UISettings,
} from "../types";

const SNAPSHOT_KEY = "cadence_snapshot_v1";
const FLUSH_DELAY_MS = 250;

export interface WorkspaceSnapshot {
  version: 1;
  savedAt: number;
  settings?: UISettings;
  calendars?: CalendarInfo[];
  projects?: ProjectInfo[];
  labels?: LabelItem[];
  tasks?: TaskItem[];
  events?: CalendarEventItem[];
  range?: { start: string; end: string };
}

let memSnapshot: WorkspaceSnapshot | null | undefined = undefined;
let flushTimer: number | null = null;
let unloadBound = false;

function flushSnapshot(): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!memSnapshot) return;
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(memSnapshot));
  } catch {
    // ignore storage quota errors
  }
}

function ensureUnloadFlush(): void {
  if (unloadBound || typeof window === "undefined") return;
  unloadBound = true;
  window.addEventListener("beforeunload", flushSnapshot);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushSnapshot();
  });
}

export function loadSnapshot(): WorkspaceSnapshot | null {
  if (memSnapshot !== undefined) return memSnapshot;
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) {
      memSnapshot = null;
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>;
    if (parsed.version !== 1) {
      memSnapshot = null;
      return null;
    }
    memSnapshot = parsed as WorkspaceSnapshot;
    return memSnapshot;
  } catch {
    memSnapshot = null;
    return null;
  }
}

export function saveSnapshot(patch: Omit<WorkspaceSnapshot, "version" | "savedAt">): void {
  ensureUnloadFlush();
  const existing = loadSnapshot();
  memSnapshot = {
    ...(existing || {}),
    ...patch,
    version: 1,
    savedAt: Date.now(),
  };
  if (typeof window === "undefined") return;
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(flushSnapshot, FLUSH_DELAY_MS);
}

export function clearSnapshot(): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  memSnapshot = null;
  try {
    localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}
