import type {
  CalendarEventItem,
  CalendarInfo,
  LabelItem,
  ProjectInfo,
  TaskItem,
  UISettings,
} from "../types";

const SNAPSHOT_KEY = "cadence_snapshot_v1";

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

export function loadSnapshot(): WorkspaceSnapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>;
    if (parsed.version !== 1) return null;
    return parsed as WorkspaceSnapshot;
  } catch {
    return null;
  }
}

export function saveSnapshot(patch: Omit<WorkspaceSnapshot, "version" | "savedAt">): void {
  try {
    const existing = loadSnapshot();
    const next: WorkspaceSnapshot = {
      ...(existing || {}),
      ...patch,
      version: 1,
      savedAt: Date.now(),
    };
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSnapshot(): void {
  try {
    localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore storage errors
  }
}
