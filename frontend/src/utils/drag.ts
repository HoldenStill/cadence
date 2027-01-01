import type { TaskItem } from "../types";

export function isPointInDeleteZone(clientX: number, clientY: number): boolean {
  const el = document.getElementById("cadence-drag-delete-zone");
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return (
    clientX >= r.left - 12 &&
    clientX <= r.right + 12 &&
    clientY >= r.top - 12 &&
    clientY <= r.bottom + 12
  );
}

/** Return true when targetParentId is a descendant of ancestorId (cycle check). */
export function isTaskDescendant(
  tasks: TaskItem[],
  ancestorId: number,
  candidateId: number,
): boolean {
  const parentById = new Map<number, number | null>();
  for (const t of tasks) parentById.set(t.id, t.parent_task_id ?? null);
  let cursor: number | null = parentById.get(candidateId) ?? null;
  const visited = new Set<number>();
  while (cursor !== null && !visited.has(cursor)) {
    if (cursor === ancestorId) return true;
    visited.add(cursor);
    cursor = parentById.get(cursor) ?? null;
  }
  return false;
}

/** Return true when dragging childId onto targetParentId should nest childId as a subtask. */
export function canNestTaskUnder(
  tasks: TaskItem[],
  childId: number,
  targetParentId: number,
): boolean {
  if (childId === targetParentId) return false;
  const child = tasks.find((t) => t.id === childId);
  if (!child) return false;
  if (child.parent_task_id === targetParentId) return false;
  if (!tasks.some((t) => t.id === targetParentId)) return false;
  return !isTaskDescendant(tasks, childId, targetParentId);
}

/** Immutably reparent childId under newParentId (or null to make top-level). */
export function reparentTaskList(
  tasks: TaskItem[],
  childId: number,
  newParentId: number | null,
): TaskItem[] {
  const child = tasks.find((t) => t.id === childId);
  if (!child) return tasks;
  const oldParentId = child.parent_task_id ?? null;
  if (oldParentId === newParentId) return tasks;
  const newParent = newParentId !== null ? tasks.find((t) => t.id === newParentId) : undefined;
  const subEntry = {
    id: child.id,
    title: child.title,
    done: child.done,
    project_id: child.project_id,
  };
  return tasks.map((t) => {
    if (t.id === childId) {
      return {
        ...t,
        parent_task_id: newParentId,
        parent_task_title: newParent ? newParent.title : null,
      };
    }
    if (oldParentId !== null && t.id === oldParentId) {
      return {
        ...t,
        subtasks: t.subtasks.filter((s) => s.id !== childId),
      };
    }
    if (newParentId !== null && t.id === newParentId) {
      const exists = t.subtasks.some((s) => s.id === childId);
      return exists ? t : { ...t, subtasks: [...t.subtasks, subEntry] };
    }
    return t;
  });
}
