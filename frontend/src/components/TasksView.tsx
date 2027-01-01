import { FormEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  FolderKanban,
  GripVertical,
  Inbox,
  Kanban,
  List,
  ListChecks,
  MoreVertical,
  Pencil,
  Plus,
  Repeat,
  Search,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type {
  BucketItem,
  LabelItem,
  ProjectInfo,
  SmartListKey,
  TaskGroupKey,
  TaskItem,
  TaskSortKey,
  TasksLayoutMode,
} from "../types";
import { EVENT_PALETTE, PRIORITY_LABELS } from "../types";
import { describeTaskRepeat, formatEstimate } from "../utils/rrule";
import { canNestTaskUnder } from "../utils/drag";
import { parseQuickAdd } from "../utils/nlpQuickAdd";

export type TasksNavState =
  | { kind: "smart"; key: SmartListKey }
  | { kind: "project"; projectId: number }
  | { kind: "label"; labelId: number };

interface TasksViewProps {
  tasks: TaskItem[];
  projects: ProjectInfo[];
  labels: LabelItem[];
  navMode: TasksNavState;
  onChangeNavMode: (next: TasksNavState) => void;
  mobileNavOpen?: boolean;
  onCloseMobileNav?: () => void;
  layout: TasksLayoutMode;
  onChangeLayout: (next: TasksLayoutMode) => void;
  taskViewMode: "tree" | "flat";
  onChangeTaskViewMode: (next: "tree" | "flat") => void;
  onRefreshAll: () => Promise<void>;
  onOptimisticTaskPatch: (
    taskId: number,
    patch: Partial<TaskItem>,
    request: () => Promise<unknown>,
    successMsg?: string,
  ) => Promise<void>;
  onOptimisticTaskCreate: (temp: TaskItem) => void;
  onOptimisticTaskReplace: (tempId: number, real: TaskItem | null) => void;
  onSelectTask: (task: TaskItem) => void;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onToggleFavorite: (task: TaskItem) => Promise<void>;
  onScheduleTask: (task: TaskItem) => Promise<void>;
  onRequestDeleteTask: (task: TaskItem) => void;
  onTaskContextMenu: (task: TaskItem, x: number, y: number) => void;
  onProjectContextMenu?: (project: ProjectInfo, x: number, y: number) => void;
  onLabelContextMenu?: (label: LabelItem, x: number, y: number) => void;
  onTaskDragChange?: (task: TaskItem | null) => void;
  onSetTaskParent?: (task: TaskItem, parentTaskId: number | null) => Promise<void>;
  onMoveTaskBucket?: (
    task: TaskItem,
    bucket: BucketItem,
    prevBucketId: number,
  ) => void;
  notify: (msg: string) => void;
}

function getTodayStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const TasksView = memo(function TasksView({
  tasks,
  projects,
  labels,
  navMode,
  onChangeNavMode,
  mobileNavOpen = false,
  onCloseMobileNav,
  layout,
  onChangeLayout,
  taskViewMode,
  onChangeTaskViewMode,
  onRefreshAll,
  onOptimisticTaskPatch,
  onOptimisticTaskCreate,
  onOptimisticTaskReplace,
  onSelectTask,
  onToggleTaskDone,
  onToggleFavorite,
  onScheduleTask,
  onRequestDeleteTask,
  onTaskContextMenu,
  onProjectContextMenu,
  onLabelContextMenu,
  onTaskDragChange,
  onSetTaskParent,
  onMoveTaskBucket,
  notify,
}: TasksViewProps) {
  const [search, setSearch] = useState("");
  const [listSortBy, setListSortBy] = useState<TaskSortKey>("due_date");
  const [kanbanSortBy, setKanbanSortBy] = useState<TaskSortKey>("manual");
  const sortBy = layout === "kanban" ? kanbanSortBy : listSortBy;
  const setSortBy = (next: TaskSortKey) => {
    if (layout === "kanban") setKanbanSortBy(next);
    else setListSortBy(next);
  };
  const [groupBy, setGroupBy] = useState<TaskGroupKey>("none");
  const [quickTitle, setQuickTitle] = useState("");
  const [nlpDismissed, setNlpDismissed] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() => new Set());
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const hasActiveFilters = Boolean(
    search.trim() ||
      (layout === "kanban" ? kanbanSortBy !== "manual" : listSortBy !== "due_date") ||
      groupBy !== "none" ||
      taskViewMode !== "tree" ||
      layout !== "list",
  );

  // Project/Label inline creation
  const [addingProject, setAddingProject] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjColor, setNewProjColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState<string>(EVENT_PALETTE[1].hex);

  // Kanban buckets & authoritative bucket->taskIds map from Vikunja view endpoint
  const [buckets, setBuckets] = useState<BucketItem[]>([]);
  const [kanbanMap, setKanbanMap] = useState<Record<string, number[]>>({});
  const [newBucketTitle, setNewBucketTitle] = useState("");
  const [editingBucketId, setEditingBucketId] = useState<number | null>(null);
  const [editBucketTitle, setEditBucketTitle] = useState("");
  const [confirmDeleteBucketId, setConfirmDeleteBucketId] = useState<number | null>(null);
  const [draggedTaskId, setDraggedTaskId] = useState<number | null>(null);
  const [dragOverProjectId, setDragOverProjectId] = useState<number | null>(null);
  const [dragOverSubtaskTargetId, setDragOverSubtaskTargetId] = useState<number | null>(null);
  const [dragOverBucketId, setDragOverBucketId] = useState<number | null>(null);
  const [dragOverCardTarget, setDragOverCardTarget] = useState<{
    bucketId: number;
    taskId: number;
    position: "before" | "after";
  } | null>(null);
  const [collapsedBuckets, setCollapsedBuckets] = useState<Set<number>>(() => new Set());
  const [isMobile, setIsMobile] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth <= 768,
  );
  const [touchDrag, setTouchDrag] = useState<{
    task: TaskItem;
    x: number;
    y: number;
    width: number;
  } | null>(null);
  const kanbanBoardRef = useRef<HTMLDivElement>(null);
  const touchDragStateRef = useRef<{
    task: TaskItem;
    pointerId: number;
    y: number;
    targetBucketId: number | null;
    rafId: number | null;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    return () => {
      if (touchDragStateRef.current?.rafId != null) {
        cancelAnimationFrame(touchDragStateRef.current.rafId);
      }
    };
  }, []);

  const today = useMemo(() => getTodayStr(), []);
  const inboxProject = projects.find((p) => p.title.toLowerCase() === "inbox") || projects[0];
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const parsedQuickNlp = useMemo(() => {
    if (!quickTitle.trim() || nlpDismissed) return null;
    const res = parseQuickAdd(quickTitle, "task", projects, [], 60, new Date(), labels);
    return res.chips.length > 0 && res.cleanTitle.length > 0 ? res : null;
  }, [quickTitle, nlpDismissed, projects, labels]);

  const activeProjectId =
    navMode.kind === "project"
      ? navMode.projectId
      : navMode.kind === "smart" && navMode.key === "inbox" && inboxProject
        ? inboxProject.id
        : null;

  const refreshKanban = useCallback(async () => {
    if (layout !== "kanban" || !activeProjectId) {
      setBuckets([]);
      setKanbanMap({});
      return;
    }
    try {
      const [bList, bMap] = await Promise.all([
        api.listProjectBuckets(activeProjectId),
        api.getKanbanMap(activeProjectId),
      ]);
      setBuckets(bList);
      setKanbanMap(bMap);
    } catch {
      setBuckets([]);
      setKanbanMap({});
    }
  }, [layout, activeProjectId]);

  useEffect(() => {
    void refreshKanban();
  }, [refreshKanban]);

  const counts = useMemo(() => {
    const open = tasks.filter((t) => !t.done);
    return {
      all: open.length,
      inbox: inboxProject ? open.filter((t) => t.project_id === inboxProject.id).length : 0,
      today: open.filter((t) => t.due_date?.slice(0, 10) === today).length,
      upcoming: open.filter((t) => t.due_date && t.due_date.slice(0, 10) > today).length,
      overdue: open.filter((t) => t.due_date && t.due_date.slice(0, 10) < today).length,
      favorites: open.filter((t) => t.is_favorite).length,
      completed: tasks.filter((t) => t.done).length,
    };
  }, [tasks, inboxProject, today]);

  const filteredTasks = useMemo(() => {
    let list = tasks;
    if (navMode.kind === "smart") {
      switch (navMode.key) {
        case "all":
          list = list.filter((t) => !t.done);
          break;
        case "inbox":
          list = list.filter((t) => !t.done && (!inboxProject || t.project_id === inboxProject.id));
          break;
        case "today":
          list = list.filter((t) => !t.done && t.due_date?.slice(0, 10) === today);
          break;
        case "upcoming":
          list = list.filter((t) => !t.done && t.due_date && t.due_date.slice(0, 10) > today);
          break;
        case "overdue":
          list = list.filter((t) => !t.done && t.due_date && t.due_date.slice(0, 10) < today);
          break;
        case "favorites":
          list = list.filter((t) => !t.done && t.is_favorite);
          break;
        case "completed":
          list = list.filter((t) => t.done);
          break;
      }
    } else if (navMode.kind === "project") {
      list = list.filter((t) => t.project_id === navMode.projectId && !t.done);
    } else {
      list = list.filter(
        (t) => !t.done && t.label_items.some((lbl) => lbl.id === navMode.labelId),
      );
    }

    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.description || "").toLowerCase().includes(q) ||
          t.labels.some((l) => l.toLowerCase().includes(q)),
      );
    }

    return [...list].sort((a, b) => {
      if (sortBy === "manual") return 0;
      if (sortBy === "priority") return (b.priority || 0) - (a.priority || 0);
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "created") return (b.created || "").localeCompare(a.created || "");
      const ad = a.due_date || "9999-99-99";
      const bd = b.due_date || "9999-99-99";
      return ad.localeCompare(bd);
    });
  }, [tasks, navMode, inboxProject, today, search, sortBy]);

  const taskBucketLookup = useMemo(() => {
    const map = new Map<number, number>();
    for (const [bIdStr, tIds] of Object.entries(kanbanMap)) {
      const bId = Number(bIdStr);
      for (const tid of tIds) map.set(tid, bId);
    }
    return map;
  }, [kanbanMap]);

  const orderAsTree = useCallback(
    (items: TaskItem[]) => {
      if (taskViewMode === "flat") {
        return items.map((task) => ({ task, depth: 0, childCount: 0 }));
      }
      const idSet = new Set(items.map((t) => t.id));
      const childrenByParent = new Map<number, TaskItem[]>();
      for (const t of items) {
        if (t.parent_task_id && idSet.has(t.parent_task_id)) {
          childrenByParent.set(t.parent_task_id, [...(childrenByParent.get(t.parent_task_id) || []), t]);
        }
      }
      const out: { task: TaskItem; depth: number; childCount: number }[] = [];
      const visited = new Set<number>();
      const roots = items.filter((t) => !t.parent_task_id || !idSet.has(t.parent_task_id));
      const visit = (node: TaskItem, depth: number) => {
        if (visited.has(node.id)) return;
        visited.add(node.id);
        const kids = childrenByParent.get(node.id) || [];
        out.push({ task: node, depth, childCount: kids.length });
        if (!collapsedIds.has(node.id)) {
          for (const k of kids) visit(k, depth + 1);
        }
      };
      for (const r of roots) visit(r, 0);
      return out;
    },
    [taskViewMode, collapsedIds],
  );

  const groupedTasks = useMemo(() => {
    if (groupBy === "none") return [{ key: "all", title: "", items: filteredTasks }];
    const map = new Map<string, TaskItem[]>();
    for (const t of filteredTasks) {
      let gKey = "Other";
      if (groupBy === "project") {
        gKey = projectMap.get(t.project_id)?.title || "Inbox";
      } else if (groupBy === "priority") {
        gKey = PRIORITY_LABELS[t.priority]?.label || "None";
      } else if (groupBy === "due_date") {
        const d = t.due_date?.slice(0, 10);
        if (!d) gKey = "No due date";
        else if (d < today) gKey = "Overdue";
        else if (d === today) gKey = "Today";
        else gKey = d;
      }
      map.set(gKey, [...(map.get(gKey) || []), t]);
    }
    return Array.from(map.entries()).map(([title, items]) => ({ key: title, title, items }));
  }, [filteredTasks, groupBy, projectMap, today]);

  const headerTitle = useMemo(() => {
    if (navMode.kind === "smart") {
      const titles: Record<SmartListKey, string> = {
        all: "All open tasks",
        inbox: "Inbox",
        today: "Today",
        upcoming: "Upcoming",
        overdue: "Overdue",
        favorites: "Favorites",
        completed: "Completed",
      };
      return titles[navMode.key];
    }
    if (navMode.kind === "project") {
      return projectMap.get(navMode.projectId)?.title || "Project";
    }
    return labels.find((l) => l.id === navMode.labelId)?.title || "Label";
  }, [navMode, projectMap, labels]);

  function toggleCollapse(id: number) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleQuickAdd(e: FormEvent) {
    e.preventDefault();
    const raw = quickTitle.trim();
    if (!raw) return;
    const parsed = parsedQuickNlp;
    const titleToUse = parsed ? parsed.cleanTitle : raw;
    setQuickTitle("");
    setNlpDismissed(false);
    const tempId = -Date.now();
    const due = parsed?.dueDate ?? (navMode.kind === "smart" && navMode.key === "today" ? today : null);
    const isFav = Boolean(parsed?.isFavorite) || (navMode.kind === "smart" && navMode.key === "favorites");
    const baseLabelIds = navMode.kind === "label" ? [navMode.labelId] : [];
    const mergedLabelIds = Array.from(new Set([...baseLabelIds, ...(parsed?.labelIds || [])]));
    const lblItems = labels.filter((l) => mergedLabelIds.includes(l.id));
    const targetProject = parsed?.projectId ?? activeProjectId ?? inboxProject?.id ?? 1;
    onOptimisticTaskCreate({
      id: tempId,
      title: titleToUse,
      description: null,
      done: false,
      project_id: targetProject,
      priority: parsed?.priority ?? 0,
      due_date: due,
      hex_color: null,
      is_favorite: isFav,
      repeat_after: 0,
      repeat_mode: 0,
      bucket_id: 0,
      estimate_minutes: parsed?.durationMinutes ?? null,
      parent_task_id: null,
      parent_task_title: null,
      created: new Date().toISOString(),
      labels: lblItems.map((l) => l.title),
      label_items: lblItems,
      subtasks: [],
      linked_events: [],
    });
    notify("Task added");
    try {
      const created = await api.createTask({
        title: titleToUse,
        project_id: parsed?.projectId ?? activeProjectId,
        due_date: due,
        priority: parsed?.priority,
        is_favorite: isFav,
        estimate_minutes: parsed?.durationMinutes ?? null,
        label_ids: mergedLabelIds.length > 0 ? mergedLabelIds : undefined,
      });
      onOptimisticTaskReplace(tempId, created);
      if (layout === "kanban" && activeProjectId) void refreshKanban();
    } catch (err) {
      onOptimisticTaskReplace(tempId, null);
      notify(err instanceof Error ? err.message : "Failed to add task");
    }
  }

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name) return;
    const created = await api.createProject({ title: name, hex_color: newProjColor });
    setNewProjName("");
    setAddingProject(false);
    await onRefreshAll();
    onChangeNavMode({ kind: "project", projectId: created.id });
    notify(`Created project "${created.title}"`);
  }

  async function handleDeleteProject(proj: ProjectInfo) {
    await api.deleteProject(proj.id);
    if (navMode.kind === "project" && navMode.projectId === proj.id) {
      onChangeNavMode({ kind: "smart", key: "all" });
    }
    await onRefreshAll();
    notify(`Deleted project "${proj.title}"`);
  }

  async function handleCreateLabel(e: FormEvent) {
    e.preventDefault();
    const name = newLabelName.trim();
    if (!name) return;
    await api.createLabel(name, newLabelColor);
    setNewLabelName("");
    setAddingLabel(false);
    await onRefreshAll();
    notify(`Created label "${name}"`);
  }

  async function handleDeleteLabel(lbl: LabelItem) {
    await api.deleteLabel(lbl.id);
    if (navMode.kind === "label" && navMode.labelId === lbl.id) {
      onChangeNavMode({ kind: "smart", key: "all" });
    }
    await onRefreshAll();
    notify(`Deleted label "${lbl.title}"`);
  }

  async function handleAddBucket(e: FormEvent) {
    e.preventDefault();
    if (!activeProjectId || !newBucketTitle.trim()) return;
    try {
      await api.createProjectBucket(activeProjectId, newBucketTitle.trim());
      setNewBucketTitle("");
      await refreshKanban();
      notify("Column added");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to add column");
    }
  }

  async function handleRenameBucket(bucket: BucketItem) {
    const trimmed = editBucketTitle.trim();
    setEditingBucketId(null);
    if (!activeProjectId || !trimmed || trimmed === bucket.title) return;
    const prev = buckets;
    setBuckets((cur) => cur.map((b) => (b.id === bucket.id ? { ...b, title: trimmed } : b)));
    try {
      await api.updateProjectBucket(activeProjectId, bucket.id, { title: trimmed });
      notify(`Renamed column to "${trimmed}"`);
    } catch (err) {
      setBuckets(prev);
      notify(err instanceof Error ? err.message : "Failed to rename column");
    }
  }

  async function handleDeleteBucket(bucket: BucketItem) {
    if (!activeProjectId) return;
    setConfirmDeleteBucketId(null);
    try {
      await api.deleteProjectBucket(activeProjectId, bucket.id);
      await refreshKanban();
      notify(`Deleted column "${bucket.title}"`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to delete column");
    }
  }

  async function handleReorderCard(
    bucket: BucketItem,
    targetTaskId: number,
    position: "before" | "after",
    rawDataId?: string,
  ) {
    setDragOverCardTarget(null);
    setDragOverBucketId(null);
    const movingId = draggedTaskId ?? (rawDataId ? Number(rawDataId) : null);
    setDraggedTaskId(null);
    onTaskDragChange?.(null);
    if (!activeProjectId || movingId === null || Number.isNaN(movingId) || movingId === targetTaskId) {
      return;
    }
    if (kanbanSortBy !== "manual") {
      notify("Switch sort to Manual to reorder cards");
      return;
    }
    const existingIds = (kanbanMap[String(bucket.id)] || []).filter((id) => id !== movingId);
    const bucketTaskIds = filteredTasks
      .filter((t) => {
        const mapped = taskBucketLookup.get(t.id) || t.bucket_id;
        return mapped === bucket.id || (!mapped && buckets[0]?.id === bucket.id);
      })
      .map((t) => t.id)
      .filter((id) => id !== movingId);
    // Merge existing mapped order with any unmapped tasks in this column
    const baseOrder = [...existingIds];
    for (const id of bucketTaskIds) {
      if (!baseOrder.includes(id)) baseOrder.push(id);
    }
    const targetIdx = baseOrder.indexOf(targetTaskId);
    if (targetIdx === -1) return;
    const insertIdx = position === "after" ? targetIdx + 1 : targetIdx;
    baseOrder.splice(insertIdx, 0, movingId);

    const prevMap = kanbanMap;
    setKanbanMap((prev) => {
      const next: Record<string, number[]> = {};
      for (const [k, ids] of Object.entries(prev)) {
        next[k] = ids.filter((id) => id !== movingId);
      }
      next[String(bucket.id)] = baseOrder;
      return next;
    });
    try {
      const updatedMap = await api.reorderBucketTasks(activeProjectId, bucket.id, baseOrder);
      setKanbanMap(updatedMap);
    } catch (err) {
      setKanbanMap(prevMap);
      notify(err instanceof Error ? err.message : "Failed to reorder card");
    }
  }

  async function moveTaskToBucket(taskId: number, bucket: BucketItem) {
    const task = tasks.find((t) => t.id === taskId);
    const prevMap = kanbanMap;
    const prevBucketId = taskBucketLookup.get(taskId) || task?.bucket_id || 0;
    if (prevBucketId === bucket.id) return;

    setKanbanMap((prev) => {
      const next: Record<string, number[]> = {};
      for (const [k, ids] of Object.entries(prev)) {
        next[k] = ids.filter((id) => id !== taskId);
      }
      const key = String(bucket.id);
      next[key] = [...(next[key] || []), taskId];
      return next;
    });

    if (task && onMoveTaskBucket) {
      onMoveTaskBucket(task, bucket, prevBucketId);
    }

    await onOptimisticTaskPatch(
      taskId,
      {
        bucket_id: bucket.id,
        ...(bucket.is_done_bucket ? { done: true } : {}),
      },
      async () => {
        try {
          await api.updateTask(taskId, {
            bucket_id: bucket.id,
            done: bucket.is_done_bucket ? true : undefined,
          });
        } catch (err) {
          setKanbanMap(prevMap);
          throw err;
        }
      },
      `Moved to ${bucket.title}`,
    );
  }

  async function handleDropOnBucket(bucket: BucketItem, rawDataId?: string) {
    setDragOverBucketId(null);
    setDragOverCardTarget(null);
    const taskId = draggedTaskId ?? (rawDataId ? Number(rawDataId) : null);
    setDraggedTaskId(null);
    onTaskDragChange?.(null);
    if (taskId === null || Number.isNaN(taskId)) return;
    await moveTaskToBucket(taskId, bucket);
  }

  function startTouchDragLoop() {
    const tick = () => {
      const st = touchDragStateRef.current;
      const board = kanbanBoardRef.current;
      if (!st || !board) return;
      const rect = board.getBoundingClientRect();
      const topZone = rect.top + 72;
      const bottomZone = rect.bottom - 96;
      if (st.y < topZone) {
        const intensity = Math.min(1, (topZone - st.y) / 72);
        board.scrollTop -= Math.max(2, intensity * 13);
      } else if (st.y > bottomZone) {
        const intensity = Math.min(1, (st.y - bottomZone) / 96);
        board.scrollTop += Math.max(2, intensity * 13);
      }
      st.rafId = requestAnimationFrame(tick);
    };
    if (touchDragStateRef.current && touchDragStateRef.current.rafId == null) {
      touchDragStateRef.current.rafId = requestAnimationFrame(tick);
    }
  }

  function updateTouchDropTarget(clientX: number, clientY: number) {
    const els = document.elementsFromPoint(clientX, clientY);
    const colEl = els.find((el) => el instanceof HTMLElement && el.dataset.bucketId) as
      | HTMLElement
      | undefined;
    const nextId = colEl ? Number(colEl.dataset.bucketId) : null;
    if (touchDragStateRef.current) {
      touchDragStateRef.current.targetBucketId = nextId;
    }
    setDragOverBucketId(nextId);
  }

  function handleTouchDragStart(e: React.PointerEvent<HTMLButtonElement>, task: TaskItem) {
    if (!isMobile) return;
    e.stopPropagation();
    e.preventDefault();
    const card = e.currentTarget.closest(".kanban-card") as HTMLElement | null;
    const width = card?.offsetWidth || 300;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore pointer capture issues
    }
    touchDragStateRef.current = {
      task,
      pointerId: e.pointerId,
      y: e.clientY,
      targetBucketId: null,
      rafId: null,
    };
    setTouchDrag({ task, x: e.clientX, y: e.clientY, width });
    updateTouchDropTarget(e.clientX, e.clientY);
    startTouchDragLoop();
  }

  function handleTouchDragMove(e: React.PointerEvent<HTMLButtonElement>) {
    const st = touchDragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    e.stopPropagation();
    st.y = e.clientY;
    setTouchDrag((cur) => (cur ? { ...cur, x: e.clientX, y: e.clientY } : null));
    updateTouchDropTarget(e.clientX, e.clientY);
  }

  function handleTouchDragEnd(e: React.PointerEvent<HTMLButtonElement>) {
    const st = touchDragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    if (st.rafId != null) cancelAnimationFrame(st.rafId);
    const targetId = st.targetBucketId;
    const taskId = st.task.id;
    touchDragStateRef.current = null;
    setTouchDrag(null);
    setDragOverBucketId(null);
    if (targetId != null) {
      const targetBucket = buckets.find((b) => b.id === targetId);
      if (targetBucket) void moveTaskToBucket(taskId, targetBucket);
    }
  }

  async function handleDropOnProject(project: ProjectInfo, rawDataId?: string) {
    setDragOverProjectId(null);
    setDragOverSubtaskTargetId(null);
    const taskId = draggedTaskId ?? (rawDataId ? Number(rawDataId) : null);
    setDraggedTaskId(null);
    onTaskDragChange?.(null);
    if (taskId === null || Number.isNaN(taskId)) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.project_id === project.id) return;
    await onOptimisticTaskPatch(
      taskId,
      { project_id: project.id },
      () => api.updateTask(taskId, { project_id: project.id }),
      `Moved to ${project.title}`,
    );
  }

  async function handleDropOnTaskAsSubtask(targetTask: TaskItem, rawTaskId: string) {
    const childId = draggedTaskId ?? (rawTaskId ? Number(rawTaskId) : null);
    setDragOverSubtaskTargetId(null);
    setDragOverProjectId(null);
    setDraggedTaskId(null);
    onTaskDragChange?.(null);
    if (!onSetTaskParent || childId === null || Number.isNaN(childId)) return;
    if (!canNestTaskUnder(tasks, childId, targetTask.id)) return;
    const child = tasks.find((t) => t.id === childId);
    if (!child) return;
    setCollapsedIds((prev) => {
      if (!prev.has(targetTask.id)) return prev;
      const next = new Set(prev);
      next.delete(targetTask.id);
      return next;
    });
    await onSetTaskParent(child, targetTask.id);
  }

  return (
    <div className="tasks-suite">
      <aside className={`tasks-nav ${mobileNavOpen ? "mobile-drawer-open" : ""}`}>
        {onCloseMobileNav && (
          <div className="mobile-nav-close">
            <span>Lists &amp; Projects</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onCloseMobileNav}
              aria-label="Close lists"
            >
              <X size={18} />
            </button>
          </div>
        )}
        <div className="sidebar-section">
          <div className="sidebar-header">
            <span>Smart lists</span>
          </div>
          <div className="nav-list">
            {(
              [
                ["all", "All open", ListChecks, counts.all],
                ["inbox", "Inbox", Inbox, counts.inbox],
                ["today", "Today", Calendar, counts.today],
                ["upcoming", "Upcoming", CalendarClock, counts.upcoming],
                ["overdue", "Overdue", AlertCircle, counts.overdue],
                ["favorites", "Favorites", Star, counts.favorites],
                ["completed", "Completed", CheckCircle2, counts.completed],
              ] as const
            ).map(([key, label, Icon, count]) => (
              <button
                key={key}
                type="button"
                className={`nav-row ${navMode.kind === "smart" && navMode.key === key ? "active" : ""}`}
                onClick={() => {
                  onChangeNavMode({ kind: "smart", key });
                  if (layout === "kanban" && key !== "inbox") onChangeLayout("list");
                  onCloseMobileNav?.();
                }}
              >
                <Icon size={14} />
                <span style={{ flex: 1, textAlign: "left" }}>{label}</span>
                <span className="nav-count tabular">{count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-header">
            <span>Projects</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              style={{ width: 22, height: 22 }}
              onClick={() => setAddingProject((v) => !v)}
              aria-label="Add project"
            >
              <Plus size={13} />
            </button>
          </div>
          <div className="nav-list">
            {projects.map((p) => (
              <div
                key={p.id}
                data-project-id={String(p.id)}
                className={`nav-row ${navMode.kind === "project" && navMode.projectId === p.id ? "active" : ""} ${dragOverProjectId === p.id ? "drop-target" : ""}`}
                onClick={() => {
                  onChangeNavMode({ kind: "project", projectId: p.id });
                  onCloseMobileNav?.();
                }}
                onContextMenu={(e) => {
                  if (!onProjectContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onProjectContextMenu(p, e.clientX, e.clientY);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverProjectId !== p.id) setDragOverProjectId(p.id);
                }}
                onDragLeave={(e) => {
                  if (
                    dragOverProjectId === p.id &&
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setDragOverProjectId(null);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const raw = e.dataTransfer.getData("text/plain") || undefined;
                  void handleDropOnProject(p, raw);
                }}
                role="button"
                tabIndex={0}
              >
                <span className="project-dot" style={{ background: p.hex_color || "#5B8DEF" }} />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {p.title}
                </span>
                <span className="nav-count tabular">
                  {tasks.filter((t) => !t.done && t.project_id === p.id).length}
                </span>
                <span className="row-action-slot">
                  {p.title.toLowerCase() !== "inbox" && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon row-hover-action"
                      style={{ width: 20, height: 20 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteProject(p);
                      }}
                      aria-label={`Delete project ${p.title}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>

          {addingProject && (
            <form onSubmit={handleCreateProject} style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                type="text"
                className="input input-full"
                placeholder="Project name"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                autoFocus
              />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", gap: 4 }}>
                  {EVENT_PALETTE.slice(0, 6).map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className={`swatch-btn ${newProjColor === c.hex ? "selected" : ""}`}
                      style={{ width: 16, height: 16, background: c.hex }}
                      onClick={() => setNewProjColor(c.hex)}
                    />
                  ))}
                </div>
                <button type="submit" className="btn btn-primary" style={{ height: 25, fontSize: 12 }}>
                  Add
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="sidebar-section" style={{ borderBottom: "none" }}>
          <div className="sidebar-header">
            <span>Labels</span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              style={{ width: 22, height: 22 }}
              onClick={() => setAddingLabel((v) => !v)}
              aria-label="Add label"
            >
              <Plus size={13} />
            </button>
          </div>
          <div className="nav-list">
            {labels.map((lbl) => (
              <div
                key={lbl.id}
                className={`nav-row ${navMode.kind === "label" && navMode.labelId === lbl.id ? "active" : ""}`}
                onClick={() => {
                  onChangeNavMode({ kind: "label", labelId: lbl.id });
                  onCloseMobileNav?.();
                }}
                onContextMenu={(e) => {
                  if (!onLabelContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onLabelContextMenu(lbl, e.clientX, e.clientY);
                }}
                role="button"
                tabIndex={0}
              >
                <Tag size={13} style={{ color: lbl.hex_color || "#5B8DEF" }} />
                <span style={{ flex: 1 }}>{lbl.title}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon row-hover-action"
                  style={{ width: 20, height: 20 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteLabel(lbl);
                  }}
                  aria-label={`Delete label ${lbl.title}`}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
            {labels.length === 0 && (
              <div style={{ color: "var(--text-muted)", fontSize: 12, padding: "2px 6px" }}>
                No labels yet.
              </div>
            )}
          </div>
          {addingLabel && (
            <form onSubmit={handleCreateLabel} style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                type="text"
                className="input input-full"
                placeholder="Label name"
                value={newLabelName}
                onChange={(e) => setNewLabelName(e.target.value)}
                autoFocus
              />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", gap: 4 }}>
                  {EVENT_PALETTE.slice(0, 6).map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className={`swatch-btn ${newLabelColor === c.hex ? "selected" : ""}`}
                      style={{ width: 16, height: 16, background: c.hex }}
                      onClick={() => setNewLabelColor(c.hex)}
                    />
                  ))}
                </div>
                <button type="submit" className="btn btn-primary" style={{ height: 25, fontSize: 12 }}>
                  Add
                </button>
              </div>
            </form>
          )}
        </div>
      </aside>

      <main className="tasks-main">
        <div className={`tasks-toolbar ${mobileFiltersOpen ? "mobile-filters-open" : ""}`}>
          <div className="tasks-toolbar-head" style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 650, letterSpacing: "-0.02em" }}>
                {headerTitle}
              </h2>
              <span className="nav-count tabular">{filteredTasks.length}</span>
            </div>
            <button
              type="button"
              className={`btn btn-ghost btn-icon mobile-only-btn mobile-filters-toggle ${mobileFiltersOpen ? "active" : ""}`}
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              aria-label="Toggle filters, sort, and view options"
            >
              <SlidersHorizontal size={17} />
              {hasActiveFilters && <span className="mobile-filter-dot" aria-hidden="true" />}
            </button>
          </div>

          <div className="tasks-toolbar-controls" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div className="search-wrap">
              <Search size={13} style={{ color: "var(--text-muted)" }} />
              <input
                type="text"
                placeholder="Filter tasks..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <select
              className="select-compact"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as TaskSortKey)}
              aria-label="Sort tasks"
            >
              {layout === "kanban" && <option value="manual">Sort: Manual</option>}
              <option value="due_date">Sort: Due date</option>
              <option value="priority">Sort: Priority</option>
              <option value="title">Sort: Title</option>
              <option value="created">Sort: Created</option>
            </select>

            {layout === "list" && (
              <>
                <select
                  className="select-compact"
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value as TaskGroupKey)}
                  aria-label="Group tasks"
                >
                  <option value="none">Group: None</option>
                  <option value="project">Group: Project</option>
                  <option value="priority">Group: Priority</option>
                  <option value="due_date">Group: Due date</option>
                </select>
                <div className="segmented" role="tablist" aria-label="Hierarchy mode">
                  <button
                    type="button"
                    className={taskViewMode === "tree" ? "active" : ""}
                    onClick={() => onChangeTaskViewMode("tree")}
                    title="Nested subtask tree"
                  >
                    Tree
                  </button>
                  <button
                    type="button"
                    className={taskViewMode === "flat" ? "active" : ""}
                    onClick={() => onChangeTaskViewMode("flat")}
                    title="Flat list"
                  >
                    Flat
                  </button>
                </div>
              </>
            )}

            <div className="segmented" role="tablist" aria-label="Task layout">
              <button
                type="button"
                className={layout === "list" ? "active" : ""}
                onClick={() => onChangeLayout("list")}
              >
                <List size={13} /> List
              </button>
              <button
                type="button"
                className={layout === "kanban" ? "active" : ""}
                onClick={() => onChangeLayout("kanban")}
              >
                <Kanban size={13} /> Board
              </button>
            </div>
          </div>
        </div>

        <div className="mobile-smart-chips" role="tablist" aria-label="Quick task lists">
          {(
            [
              ["all", "All", counts.all],
              ["today", "Today", counts.today],
              ["upcoming", "Upcoming", counts.upcoming],
              ["overdue", "Overdue", counts.overdue],
              ["favorites", "Starred", counts.favorites],
              ["completed", "Done", counts.completed],
            ] as const
          ).map(([key, label, count]) => {
            const active = navMode.kind === "smart" && navMode.key === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`mobile-smart-chip ${active ? "active" : ""}`}
                onClick={() => {
                  onChangeNavMode({ kind: "smart", key });
                  if (layout === "kanban") onChangeLayout("list");
                }}
              >
                <span>{label}</span>
                {count > 0 && <span className="mobile-smart-chip-count tabular">{count}</span>}
              </button>
            );
          })}
        </div>

        {!(navMode.kind === "smart" && navMode.key === "completed") && (
          <div className="tasks-quick-bar-wrap">
            <form className="tasks-quick-bar" onSubmit={handleQuickAdd}>
              <Plus size={15} style={{ color: "var(--text-muted)" }} />
              <input
                type="text"
                placeholder={`Add a task to ${headerTitle}... (e.g. tomorrow !high @label #Project)`}
                value={quickTitle}
                onChange={(e) => {
                  setQuickTitle(e.target.value);
                  setNlpDismissed(false);
                }}
              />
              <button type="submit" className="btn btn-primary" style={{ height: 28 }}>
                Add task
              </button>
            </form>
            {parsedQuickNlp && (
              <div className="nl-preview-chips nl-preview-chips-bar" aria-label="Detected fields">
                {parsedQuickNlp.chips.map((chip) => (
                  <span key={`${chip.key}-${chip.label}`} className="chip nl-chip">
                    {chip.label}
                  </span>
                ))}
                <button
                  type="button"
                  className="chip nl-chip-dismiss"
                  onClick={() => setNlpDismissed(true)}
                >
                  Keep literal
                </button>
              </div>
            )}
          </div>
        )}

        {layout === "kanban" ? (
          activeProjectId ? (
            <div ref={kanbanBoardRef} className={`kanban-board ${isMobile ? "is-vertical" : ""}`}>
              {buckets.map((bucket, idx) => {
                const rawColTasks = filteredTasks.filter((t) => {
                  const mappedBucket = taskBucketLookup.get(t.id) || t.bucket_id;
                  return mappedBucket ? mappedBucket === bucket.id : idx === 0;
                });
                const orderIds = kanbanMap[String(bucket.id)] || [];
                const colTasks =
                  sortBy === "manual"
                    ? [...rawColTasks].sort((a, b) => {
                        const ia = orderIds.indexOf(a.id);
                        const ib = orderIds.indexOf(b.id);
                        if (ia === -1 && ib === -1) return 0;
                        if (ia === -1) return 1;
                        if (ib === -1) return -1;
                        return ia - ib;
                      })
                    : rawColTasks;
                const isBucketCollapsed = isMobile && collapsedBuckets.has(bucket.id);
                const isEditingThis = editingBucketId === bucket.id;
                const isConfirmingDel = confirmDeleteBucketId === bucket.id;
                return (
                  <div
                    key={bucket.id}
                    data-bucket-id={bucket.id}
                    className={`kanban-col ${dragOverBucketId === bucket.id ? "drop-target-col" : ""} ${isBucketCollapsed ? "is-collapsed" : ""}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverBucketId !== bucket.id) setDragOverBucketId(bucket.id);
                    }}
                    onDragLeave={(e) => {
                      if (
                        dragOverBucketId === bucket.id &&
                        !e.currentTarget.contains(e.relatedTarget as Node | null)
                      ) {
                        setDragOverBucketId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const raw = e.dataTransfer.getData("text/plain") || undefined;
                      void handleDropOnBucket(bucket, raw);
                    }}
                  >
                    <div
                      className="kanban-col-header"
                      onClick={() => {
                        if (!isMobile || isEditingThis) return;
                        setCollapsedBuckets((prev) => {
                          const next = new Set(prev);
                          if (next.has(bucket.id)) next.delete(bucket.id);
                          else next.add(bucket.id);
                          return next;
                        });
                      }}
                    >
                      {isEditingThis ? (
                        <form
                          style={{ display: "flex", gap: 4, flex: 1, minWidth: 0 }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameBucket(bucket);
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="text"
                            className="input input-full"
                            style={{ height: 24, fontSize: 12.5 }}
                            value={editBucketTitle}
                            onChange={(e) => setEditBucketTitle(e.target.value)}
                            onBlur={() => void handleRenameBucket(bucket)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") setEditingBucketId(null);
                            }}
                            autoFocus
                          />
                        </form>
                      ) : (
                        <span
                          style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}
                          onDoubleClick={(e) => {
                            if (isMobile) return;
                            e.stopPropagation();
                            setEditingBucketId(bucket.id);
                            setEditBucketTitle(bucket.title);
                          }}
                        >
                          {isMobile &&
                            (isBucketCollapsed ? (
                              <ChevronRight size={15} />
                            ) : (
                              <ChevronDown size={15} />
                            ))}
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {bucket.title}
                          </span>
                        </span>
                      )}
                      <div className="kanban-col-actions" onClick={(e) => e.stopPropagation()}>
                        <span className="nav-count tabular">{colTasks.length}</span>
                        {!isEditingThis && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon row-hover-action"
                            style={{ width: 20, height: 20 }}
                            aria-label={`Rename column ${bucket.title}`}
                            title="Rename column"
                            onClick={() => {
                              setEditingBucketId(bucket.id);
                              setEditBucketTitle(bucket.title);
                            }}
                          >
                            <Pencil size={11} />
                          </button>
                        )}
                        {buckets.length > 1 && !isEditingThis && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon row-hover-action"
                            style={{ width: 20, height: 20 }}
                            aria-label={`Delete column ${bucket.title}`}
                            title="Delete column"
                            onClick={() => {
                              if (colTasks.length === 0) void handleDeleteBucket(bucket);
                              else setConfirmDeleteBucketId((cur) => (cur === bucket.id ? null : bucket.id));
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                    {isConfirmingDel && (
                      <div
                        style={{
                          padding: "8px 10px",
                          fontSize: 11.5,
                          borderBottom: "1px solid var(--border-subtle)",
                          background: "color-mix(in srgb, var(--danger) 10%, transparent)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <span>Delete column? ({colTasks.length} kept)</span>
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ height: 22, fontSize: 11, padding: "0 6px" }}
                            onClick={() => setConfirmDeleteBucketId(null)}
                          >
                            No
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger"
                            style={{ height: 22, fontSize: 11, padding: "0 6px" }}
                            onClick={() => void handleDeleteBucket(bucket)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                    {!isBucketCollapsed && (
                    <div className="kanban-col-body">
                      {colTasks.map((task) => {
                        const cardStyle = task.hex_color
                          ? {
                              borderLeftWidth: 3,
                              borderLeftColor: task.hex_color,
                              background: `color-mix(in srgb, ${task.hex_color} 10%, var(--bg-canvas))`,
                            }
                          : undefined;
                        const dropPos =
                          kanbanSortBy === "manual" &&
                          dragOverCardTarget?.bucketId === bucket.id &&
                          dragOverCardTarget.taskId === task.id
                            ? dragOverCardTarget.position
                            : null;
                        return (
                          <div
                            key={task.id}
                            className={`kanban-card ${touchDrag?.task.id === task.id ? "is-touch-dragging" : ""} ${dropPos ? `drop-line-${dropPos}` : ""}`}
                            style={cardStyle}
                            draggable={!isMobile}
                            onDragStart={(e) => {
                              if (isMobile) return;
                              e.dataTransfer.setData("text/plain", String(task.id));
                              e.dataTransfer.effectAllowed = "move";
                              setDraggedTaskId(task.id);
                              onTaskDragChange?.(task);
                            }}
                            onDragEnd={() => {
                              setDraggedTaskId(null);
                              setDragOverBucketId(null);
                              setDragOverCardTarget(null);
                              setDragOverProjectId(null);
                              onTaskDragChange?.(null);
                            }}
                            onDragOver={(e) => {
                              if (isMobile || kanbanSortBy !== "manual") return;
                              if (draggedTaskId === task.id) return;
                              e.preventDefault();
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const pos: "before" | "after" =
                                e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                              if (
                                dragOverCardTarget?.bucketId !== bucket.id ||
                                dragOverCardTarget?.taskId !== task.id ||
                                dragOverCardTarget?.position !== pos
                              ) {
                                setDragOverCardTarget({ bucketId: bucket.id, taskId: task.id, position: pos });
                              }
                            }}
                            onDrop={(e) => {
                              if (isMobile || kanbanSortBy !== "manual") return;
                              if (draggedTaskId === task.id) return;
                              e.preventDefault();
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const pos: "before" | "after" =
                                e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                              const raw = e.dataTransfer.getData("text/plain") || undefined;
                              void handleReorderCard(bucket, task.id, pos, raw);
                            }}
                            onClick={() => onSelectTask(task)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              onTaskContextMenu(task, e.clientX, e.clientY);
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "flex-start", gap: 7 }}>
                              {isMobile && (
                                <button
                                  type="button"
                                  className="kanban-drag-handle"
                                  aria-label={`Drag ${task.title} to another column`}
                                  onClick={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => handleTouchDragStart(e, task)}
                                  onPointerMove={handleTouchDragMove}
                                  onPointerUp={handleTouchDragEnd}
                                  onPointerCancel={handleTouchDragEnd}
                                >
                                  <GripVertical size={15} />
                                </button>
                              )}
                              <button
                                type="button"
                                className={`task-check ${task.done ? "checked" : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onToggleTaskDone(task);
                                }}
                              >
                                {task.done && <Check size={10} strokeWidth={3} />}
                              </button>
                              <span style={{ flex: 1, fontWeight: 500, fontSize: 13 }}>
                                {task.title}
                              </span>
                              <button
                                type="button"
                                className={`star-btn ${task.is_favorite ? "active" : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onToggleFavorite(task);
                                }}
                                aria-label="Favorite"
                              >
                                <Star size={13} fill={task.is_favorite ? "currentColor" : "none"} />
                              </button>
                            </div>
                            <div className="task-row-chips">
                              {task.parent_task_title && (
                                <span className="chip">↳ {task.parent_task_title}</span>
                              )}
                              {task.estimate_minutes ? (
                                <span className="chip tabular">
                                  <Clock size={10} /> {formatEstimate(task.estimate_minutes)}
                                </span>
                              ) : null}
                              {task.subtasks.length > 0 && (
                                <span className="chip tabular">
                                  {task.subtasks.filter((s) => s.done).length}/{task.subtasks.length}
                                </span>
                              )}
                              {task.label_items.map((lbl) => (
                                <span
                                  key={lbl.id}
                                  className="chip"
                                  style={{
                                    borderColor: lbl.hex_color || "#5B8DEF",
                                    color: lbl.hex_color || "#5B8DEF",
                                  }}
                                >
                                  {lbl.title}
                                </span>
                              ))}
                              {isMobile && buckets.length > 1 && (
                                <select
                                  className="kanban-move-select"
                                  aria-label={`Move ${task.title} to column`}
                                  value={String(bucket.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    e.stopPropagation();
                                    const nextB = buckets.find((b) => b.id === Number(e.target.value));
                                    if (nextB) void moveTaskToBucket(task.id, nextB);
                                  }}
                                >
                                  {buckets.map((b) => (
                                    <option key={b.id} value={String(b.id)}>
                                      Move → {b.title}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {colTasks.length === 0 && isMobile && (
                        <div className="kanban-empty-col">Drop task here</div>
                      )}
                    </div>
                    )}
                  </div>
                );
              })}
              <form className="kanban-add-col" onSubmit={handleAddBucket}>
                <input
                  type="text"
                  className="input input-full"
                  placeholder="+ Add column..."
                  value={newBucketTitle}
                  onChange={(e) => setNewBucketTitle(e.target.value)}
                />
              </form>
              {touchDrag && (
                <div
                  className="kanban-ghost-card"
                  style={{
                    width: touchDrag.width,
                    transform: `translate3d(${touchDrag.x - touchDrag.width / 2}px, ${touchDrag.y - 28}px, 0)`,
                  }}
                >
                  {touchDrag.task.title}
                </div>
              )}
            </div>
          ) : (
            <div className="empty-state">
              <FolderKanban size={28} style={{ opacity: 0.5 }} />
              <div>Select a specific project (or Inbox) on the left to use its Kanban board.</div>
            </div>
          )
        ) : (
          <div className="tasks-list-scroll">
            {groupedTasks.map((group) => {
              const ordered = orderAsTree(group.items);
              return (
                <div key={group.key} className="task-group">
                  {group.title && (
                    <div className="task-group-header">
                      <span>{group.title}</span>
                      <span className="nav-count tabular">{group.items.length}</span>
                    </div>
                  )}
                  {ordered.map(({ task, depth, childCount }) => {
                    const dueStr = task.due_date?.slice(0, 10);
                    const isOverdue = Boolean(dueStr && !task.done && dueStr < today);
                    const prio = PRIORITY_LABELS[task.priority] || PRIORITY_LABELS[0];
                    const proj = projectMap.get(task.project_id);
                    const repeatLabel = describeTaskRepeat(task.repeat_after, task.repeat_mode);
                    const isCollapsed = collapsedIds.has(task.id);
                    const isSubtaskDropTarget = dragOverSubtaskTargetId === task.id;
                    return (
                      <div
                        key={task.id}
                        className={`swipe-reveal-row ${depth > 0 ? "is-subtask-row" : ""}`}
                        style={{ "--tree-depth": depth } as React.CSSProperties}
                      >
                        <div
                          className={`task-row swipe-reveal-content ${task.done ? "done" : ""} ${depth > 0 ? "is-subtask" : ""} ${isSubtaskDropTarget ? "drop-target-subtask" : ""}`}
                          style={
                            task.hex_color
                              ? {
                                  borderLeftWidth: 3,
                                  borderLeftColor: task.hex_color,
                                  background: `color-mix(in srgb, ${task.hex_color} 8%, var(--bg-surface))`,
                                }
                              : undefined
                          }
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", String(task.id));
                            e.dataTransfer.effectAllowed = "move";
                            setDraggedTaskId(task.id);
                            onTaskDragChange?.(task);
                          }}
                          onDragEnd={() => {
                            setDraggedTaskId(null);
                            setDragOverProjectId(null);
                            setDragOverSubtaskTargetId(null);
                            onTaskDragChange?.(null);
                          }}
                          onDragOver={(e) => {
                            if (
                              !onSetTaskParent ||
                              draggedTaskId === null ||
                              !canNestTaskUnder(tasks, draggedTaskId, task.id)
                            ) {
                              return;
                            }
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "move";
                            if (dragOverSubtaskTargetId !== task.id) {
                              setDragOverSubtaskTargetId(task.id);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (
                              dragOverSubtaskTargetId === task.id &&
                              !e.currentTarget.contains(e.relatedTarget as Node | null)
                            ) {
                              setDragOverSubtaskTargetId(null);
                            }
                          }}
                          onDrop={(e) => {
                            if (!onSetTaskParent) return;
                            const rawId = e.dataTransfer.getData("text/plain");
                            const childId = draggedTaskId ?? (rawId ? Number(rawId) : null);
                            if (
                              childId === null ||
                              Number.isNaN(childId) ||
                              !canNestTaskUnder(tasks, childId, task.id)
                            ) {
                              return;
                            }
                            e.preventDefault();
                            e.stopPropagation();
                            void handleDropOnTaskAsSubtask(task, rawId);
                          }}
                          onClick={() => onSelectTask(task)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            onTaskContextMenu(task, e.clientX, e.clientY);
                          }}
                        >
                          {childCount > 0 && taskViewMode === "tree" && (
                            <button
                              type="button"
                              className="tree-toggle"
                              aria-label={isCollapsed ? "Expand subtasks" : "Collapse subtasks"}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleCollapse(task.id);
                              }}
                            >
                              {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                            </button>
                          )}
                          <button
                            type="button"
                            className={`task-check ${task.done ? "checked" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onToggleTaskDone(task);
                            }}
                            aria-label={task.done ? `Reopen ${task.title}` : `Complete ${task.title}`}
                          >
                            {task.done && <Check size={11} strokeWidth={3} />}
                          </button>

                          <button
                            type="button"
                            className={`star-btn ${task.is_favorite ? "active" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onToggleFavorite(task);
                            }}
                            aria-label={task.is_favorite ? "Unfavorite task" : "Favorite task"}
                          >
                            <Star size={14} fill={task.is_favorite ? "currentColor" : "none"} />
                          </button>

                          <div className="task-row-main">
                            <span className="task-row-title">{task.title}</span>
                            <div className="task-row-chips">
                              {proj && (
                                <span className="chip">
                                  <span
                                    className="project-dot"
                                    style={{ background: proj.hex_color || "#5B8DEF", width: 7, height: 7 }}
                                  />
                                  {proj.title}
                                </span>
                              )}
                              {taskViewMode === "flat" && task.parent_task_title && (
                                <span className="chip">↳ {task.parent_task_title}</span>
                              )}
                              {task.priority > 0 && (
                                <span className="chip" style={{ color: prio.color, borderColor: prio.color }}>
                                  {prio.label}
                                </span>
                              )}
                              {task.estimate_minutes ? (
                                <span className="chip tabular">
                                  <Clock size={10} /> {formatEstimate(task.estimate_minutes)}
                                </span>
                              ) : null}
                              {repeatLabel && (
                                <span className="chip">
                                  <Repeat size={10} /> {repeatLabel}
                                </span>
                              )}
                              {task.subtasks.length > 0 && (
                                <span className="chip tabular">
                                  {task.subtasks.filter((s) => s.done).length}/{task.subtasks.length}
                                </span>
                              )}
                              {task.label_items.map((lbl) => (
                                <span
                                  key={lbl.id}
                                  className="chip"
                                  style={{
                                    borderColor: lbl.hex_color || "#5B8DEF",
                                    color: lbl.hex_color || "#5B8DEF",
                                  }}
                                >
                                  {lbl.title}
                                </span>
                              ))}
                            </div>
                          </div>

                          {isSubtaskDropTarget && (
                            <span className="subtask-drop-hint">
                              <CornerDownRight size={11} />
                              Make subtask
                            </span>
                          )}

                          {dueStr && (
                            <span className={`due-pill tabular ${isOverdue ? "overdue" : ""}`}>
                              {dueStr}
                            </span>
                          )}

                          <div className="task-row-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title="Schedule on calendar"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onScheduleTask(task);
                              }}
                            >
                              <Calendar size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title="Delete task"
                              onClick={(e) => {
                                e.stopPropagation();
                                onRequestDeleteTask(task);
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title="More actions"
                              aria-label={`More actions for ${task.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                const r = e.currentTarget.getBoundingClientRect();
                                onTaskContextMenu(task, r.right, r.bottom);
                              }}
                            >
                              <MoreVertical size={14} />
                            </button>
                          </div>
                        </div>

                        <div className="swipe-reveal-panel" role="group" aria-label={`Actions for ${task.title}`}>
                          <button
                            type="button"
                            className="swipe-action-btn swipe-action-schedule"
                            aria-label={`Schedule ${task.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              e.currentTarget.closest(".swipe-reveal-row")?.scrollTo({ left: 0, behavior: "smooth" });
                              void onScheduleTask(task);
                            }}
                          >
                            <Calendar size={16} />
                            <span>Schedule</span>
                          </button>
                          <button
                            type="button"
                            className="swipe-action-btn swipe-action-delete"
                            aria-label={`Delete ${task.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              e.currentTarget.closest(".swipe-reveal-row")?.scrollTo({ left: 0, behavior: "smooth" });
                              onRequestDeleteTask(task);
                            }}
                          >
                            <Trash2 size={16} />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {filteredTasks.length === 0 && (
              <div className="empty-state">
                <CheckCircle2 size={28} style={{ opacity: 0.45 }} />
                <div>No tasks match this view.</div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
});
