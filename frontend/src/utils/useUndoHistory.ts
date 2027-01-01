import { useCallback, useEffect, useRef } from "react";

export interface HistoryEntry {
  id: string;
  label: string;
  undo: () => Promise<void> | void;
  redo: () => Promise<void> | void;
}

const MAX_HISTORY = 40;

export function useUndoHistory(
  enabled: boolean,
  onNotify: (msg: string) => void,
) {
  const pastRef = useRef<HistoryEntry[]>([]);
  const futureRef = useRef<HistoryEntry[]>([]);
  const busyRef = useRef(false);

  const push = useCallback((entry: Omit<HistoryEntry, "id"> & { id?: string }) => {
    const full: HistoryEntry = {
      ...entry,
      id: entry.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    };
    pastRef.current.push(full);
    if (pastRef.current.length > MAX_HISTORY) {
      pastRef.current.shift();
    }
    futureRef.current = [];
    return full.id;
  }, []);

  const undo = useCallback(async () => {
    if (busyRef.current) return;
    const entry = pastRef.current.pop();
    if (!entry) return;
    busyRef.current = true;
    try {
      await entry.undo();
      futureRef.current.push(entry);
      onNotify(`Undid: ${entry.label}`);
    } catch (err) {
      pastRef.current.push(entry);
      onNotify(err instanceof Error ? err.message : "Undo failed");
    } finally {
      busyRef.current = false;
    }
  }, [onNotify]);

  const undoById = useCallback(
    async (id: string) => {
      if (busyRef.current) return;
      const idx = pastRef.current.findIndex((e) => e.id === id);
      if (idx === -1) return;
      const [entry] = pastRef.current.splice(idx, 1);
      busyRef.current = true;
      try {
        await entry.undo();
        futureRef.current.push(entry);
        onNotify(`Undid: ${entry.label}`);
      } catch (err) {
        pastRef.current.splice(idx, 0, entry);
        onNotify(err instanceof Error ? err.message : "Undo failed");
      } finally {
        busyRef.current = false;
      }
    },
    [onNotify],
  );

  const redo = useCallback(async () => {
    if (busyRef.current) return;
    const entry = futureRef.current.pop();
    if (!entry) return;
    busyRef.current = true;
    try {
      await entry.redo();
      pastRef.current.push(entry);
      onNotify(`Redid: ${entry.label}`);
    } catch (err) {
      futureRef.current.push(entry);
      onNotify(err instanceof Error ? err.message : "Redo failed");
    } finally {
      busyRef.current = false;
    }
  }, [onNotify]);

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        void undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        void redo();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, undo, redo]);

  return { push, undo, undoById, redo };
}
