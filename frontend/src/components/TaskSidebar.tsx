import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Draggable } from "@fullcalendar/interaction";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Link2,
  Lock,
  MoreVertical,
  Pencil,
  Plus,
  Rss,
  Share2,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { CalendarInfo, LabelItem, ProjectInfo, TaskItem } from "../types";
import { EVENT_PALETTE } from "../types";
import { formatEstimate, minutesToDuration } from "../utils/rrule";
import { isPointInDeleteZone, canNestTaskUnder } from "../utils/drag";
import { useModalA11y } from "../utils/modalA11y";
import { parseQuickAdd } from "../utils/nlpQuickAdd";
import { ColorSwatchRow } from "./ColorSwatchRow";

interface TaskSidebarProps {
  className?: string;
  onCloseMobileNav?: () => void;
  calendars: CalendarInfo[];
  hiddenCalendars: string[];
  sharedCalendarIds?: Set<string>;
  labels?: LabelItem[];
  onToggleCalendar: (id: string) => void;
  onCalendarContextMenu?: (cal: CalendarInfo, x: number, y: number) => void;
  onCreateCalendar: (name: string, colorHex: string) => Promise<void>;
  onUpdateCalendar: (id: string, name: string, colorHex: string) => Promise<void>;
  onDeleteCalendar: (id: string) => Promise<void>;
  onOpenExternalCalendars?: () => void;
  projects: ProjectInfo[];
  selectedProjectId: number | null;
  onSelectProject: (id: number | null) => void;
  showDone: boolean;
  onToggleShowDone: () => void;
  taskViewMode: "tree" | "flat";
  tasks: TaskItem[];
  onQuickAddTask: (
    title: string,
    parsed?: {
      due_date?: string | null;
      priority?: number;
      project_id?: number | null;
      is_favorite?: boolean;
      estimate_minutes?: number | null;
      label_ids?: number[];
    },
  ) => Promise<void>;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onSelectTask: (task: TaskItem) => void;
  onTaskContextMenu: (task: TaskItem, x: number, y: number) => void;
  onTaskDragChange?: (task: TaskItem | null) => void;
  onTaskDragDelete?: (task: TaskItem) => void;
  onSetTaskParent?: (task: TaskItem, parentTaskId: number | null) => Promise<void>;
}

export function TaskSidebar({
  className = "",
  onCloseMobileNav,
  calendars,
  hiddenCalendars,
  sharedCalendarIds,
  labels = [],
  onToggleCalendar,
  onCalendarContextMenu,
  onCreateCalendar,
  onUpdateCalendar,
  onDeleteCalendar,
  onOpenExternalCalendars,
  projects,
  selectedProjectId,
  onSelectProject,
  showDone,
  onToggleShowDone,
  taskViewMode,
  tasks,
  onQuickAddTask,
  onToggleTaskDone,
  onSelectTask,
  onTaskContextMenu,
  onTaskDragChange,
  onTaskDragDelete,
  onSetTaskParent,
}: TaskSidebarProps) {
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [nlpDismissed, setNlpDismissed] = useState(false);
  const [addingCal, setAddingCal] = useState(false);
  const [newCalName, setNewCalName] = useState("");
  const [newCalColor, setNewCalColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [editingCal, setEditingCal] = useState<CalendarInfo | null>(null);
  const [editCalName, setEditCalName] = useState("");
  const [editCalColor, setEditCalColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [confirmDeleteCal, setConfirmDeleteCal] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() => new Set());
  const [dragOverSubtaskTargetId, setDragOverSubtaskTargetId] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const editCalModalRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  useModalA11y(Boolean(editingCal), editCalModalRef, () => setEditingCal(null));

  const parsedSidebarNlp = useMemo(() => {
    if (!newTaskTitle.trim() || nlpDismissed) return null;
    const res = parseQuickAdd(newTaskTitle, "task", projects, calendars, 60, new Date(), labels);
    return res.chips.length > 0 && res.cleanTitle.length > 0 ? res : null;
  }, [newTaskTitle, nlpDismissed, projects, calendars, labels]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const draggable = new Draggable(el, {
      itemSelector: ".fc-draggable-task",
      eventData: (eventEl) => {
        const taskId = eventEl.getAttribute("data-task-id");
        const title = eventEl.getAttribute("data-task-title") || "Task";
        const est = Number(eventEl.getAttribute("data-task-estimate") || 0);
        return {
          title,
          duration: minutesToDuration(est),
          create: false,
          extendedProps: {
            sourceTaskId: taskId ? Number(taskId) : undefined,
          },
        };
      },
    });
    return () => draggable.destroy();
  }, []);

  const taskIds = useMemo(() => new Set(tasks.map((t) => t.id)), [tasks]);
  const childrenByParent = useMemo(() => {
    const map = new Map<number, TaskItem[]>();
    for (const t of tasks) {
      if (t.parent_task_id && taskIds.has(t.parent_task_id)) {
        map.set(t.parent_task_id, [...(map.get(t.parent_task_id) || []), t]);
      }
    }
    return map;
  }, [tasks, taskIds]);

  const orderedRows = useMemo(() => {
    if (taskViewMode === "flat") {
      return tasks.map((task) => ({ task, depth: 0, childCount: 0 }));
    }
    const rows: { task: TaskItem; depth: number; childCount: number }[] = [];
    const visited = new Set<number>();
    const roots = tasks.filter((t) => !t.parent_task_id || !taskIds.has(t.parent_task_id));

    const pushNode = (node: TaskItem, depth: number) => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      const children = childrenByParent.get(node.id) || [];
      rows.push({ task: node, depth, childCount: children.length });
      if (!collapsedIds.has(node.id)) {
        for (const child of children) pushNode(child, depth + 1);
      }
    };
    for (const r of roots) pushNode(r, 0);
    return rows;
  }, [tasks, taskIds, taskViewMode, childrenByParent, collapsedIds]);

  function toggleCollapse(id: number) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleAddTask(e: FormEvent) {
    e.preventDefault();
    const raw = newTaskTitle.trim();
    if (!raw) return;
    const parsed = parsedSidebarNlp;
    setNewTaskTitle("");
    setNlpDismissed(false);
    if (parsed) {
      await onQuickAddTask(parsed.cleanTitle, {
        due_date: parsed.dueDate ?? null,
        priority: parsed.priority,
        project_id: parsed.projectId,
        is_favorite: parsed.isFavorite,
        estimate_minutes: parsed.durationMinutes ?? null,
        label_ids: parsed.labelIds,
      });
    } else {
      await onQuickAddTask(raw);
    }
  }

  async function handleAddCalendar(e: FormEvent) {
    e.preventDefault();
    const trimmed = newCalName.trim();
    if (!trimmed) return;
    await onCreateCalendar(trimmed, newCalColor);
    setNewCalName("");
    setAddingCal(false);
  }

  return (
    <aside className={`sidebar ${className}`}>
      {onCloseMobileNav && (
        <div className="mobile-nav-close">
          <span>Calendars &amp; Tasks</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onCloseMobileNav}
            aria-label="Close menu"
          >
            <X size={18} />
          </button>
        </div>
      )}
      <div className="sidebar-section sidebar-section-calendars">
        <div className="sidebar-header">
          <span>Calendars</span>
          <div style={{ display: "inline-flex", gap: 2 }}>
            {onOpenExternalCalendars && (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                style={{ width: 22, height: 22 }}
                onClick={onOpenExternalCalendars}
                aria-label="Subscriptions and import"
                title="Subscriptions & .ics import"
              >
                <Rss size={13} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              style={{ width: 22, height: 22 }}
              onClick={() => setAddingCal((v) => !v)}
              aria-label="Add calendar"
              title="Add calendar"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        <div className="calendar-list">
          {calendars.map((cal) => {
            const visible = !hiddenCalendars.includes(cal.id);
            const color = cal.color_hex || "#5B8DEF";
            return (
              <div
                key={cal.id}
                className="calendar-row"
                role="checkbox"
                aria-checked={visible}
                tabIndex={0}
                onClick={() => onToggleCalendar(cal.id)}
                onContextMenu={(e) => {
                  if (!onCalendarContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onCalendarContextMenu(cal, e.clientX, e.clientY);
                }}
                onKeyDown={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    onToggleCalendar(cal.id);
                  }
                }}
              >
                <span
                  className="cal-swatch"
                  style={{
                    background: visible ? color : "transparent",
                    borderColor: color,
                  }}
                >
                  {visible && <Check size={10} strokeWidth={3} />}
                </span>
                <span style={{ flex: 1, fontSize: 13 }}>{cal.name}</span>
                {sharedCalendarIds?.has(cal.id) && (
                  <span
                    title="Included in a shared feed"
                    style={{ display: "inline-flex", color: "var(--accent-primary)", opacity: 0.85 }}
                  >
                    <Share2 size={11} />
                  </span>
                )}
                {cal.read_only ? (
                  <span
                    title="Read-only subscribed calendar"
                    style={{ display: "inline-flex", color: "var(--text-muted)", paddingRight: 4 }}
                  >
                    <Lock size={11} />
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon row-hover-action"
                    style={{ width: 22, height: 22 }}
                    aria-label={`Edit calendar ${cal.name}`}
                    title={`Edit ${cal.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingCal(cal);
                      setEditCalName(cal.name);
                      setEditCalColor(cal.color_hex || EVENT_PALETTE[0].hex);
                      setConfirmDeleteCal(false);
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                )}
              </div>
            );
          })}
          {calendars.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              No calendars yet. Create one above.
            </div>
          )}
        </div>

        {addingCal && (
          <form onSubmit={handleAddCalendar} style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              type="text"
              className="input input-full"
              placeholder="Calendar name"
              value={newCalName}
              onChange={(e) => setNewCalName(e.target.value)}
              autoFocus
            />
            <div style={{ display: "flex", gap: 5, alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", gap: 4 }}>
                {EVENT_PALETTE.slice(0, 6).map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    aria-label={c.name}
                    className={`swatch-btn ${newCalColor === c.hex ? "selected" : ""}`}
                    style={{ width: 18, height: 18, background: c.hex }}
                    onClick={() => setNewCalColor(c.hex)}
                  />
                ))}
              </div>
              <button type="submit" className="btn btn-primary" style={{ height: 26, fontSize: 12 }}>
                Add
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="sidebar-section-grow">
        <div className="sidebar-header">
          <span>Tasks</span>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 400, cursor: "pointer" }}>
            <input type="checkbox" checked={showDone} onChange={onToggleShowDone} />
            <span>Show done</span>
          </label>
        </div>

        <div className="task-controls">
          <select
            className="select-compact"
            style={{ flex: 1 }}
            value={selectedProjectId === null ? "" : String(selectedProjectId)}
            onChange={(e) => onSelectProject(e.target.value ? Number(e.target.value) : null)}
            aria-label="Filter by project"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        <div className="task-list" ref={listRef}>
          {orderedRows.map(({ task, depth, childCount }) => {
            const isCollapsed = collapsedIds.has(task.id);
            const isSubtaskDropTarget = dragOverSubtaskTargetId === task.id;
            const accentStyle = task.hex_color
              ? {
                  borderLeftWidth: 3,
                  borderLeftColor: task.hex_color,
                  background: `color-mix(in srgb, ${task.hex_color} 10%, var(--bg-canvas))`,
                }
              : undefined;
            return (
              <div
                key={task.id}
                className={`task-card fc-draggable-task ${task.done ? "done" : ""} ${depth > 0 ? "is-subtask" : ""} ${isSubtaskDropTarget ? "drop-target-subtask" : ""}`}
                style={{
                  marginLeft: depth * 18,
                  ...accentStyle,
                }}
                data-task-id={String(task.id)}
                data-task-title={task.title}
                data-task-estimate={String(task.estimate_minutes || 60)}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false;
                    return;
                  }
                  onSelectTask(task);
                }}
                onPointerDown={(downEvent) => {
                  if (
                    downEvent.button !== 0 ||
                    downEvent.pointerType === "touch" ||
                    (!onTaskDragChange && !onSetTaskParent)
                  ) {
                    return;
                  }
                  activeDragCleanupRef.current?.();
                  const startX = downEvent.clientX;
                  const startY = downEvent.clientY;
                  let started = false;
                  let currentTargetId: number | null = null;
                  const findSubtaskTarget = (clientX: number, clientY: number): number | null => {
                    if (!onSetTaskParent || isPointInDeleteZone(clientX, clientY)) return null;
                    const container = listRef.current;
                    if (!container) return null;
                    const els = document.elementsFromPoint(clientX, clientY);
                    for (const el of els) {
                      const card = (el as HTMLElement).closest?.(".task-card[data-task-id]") as
                        | HTMLElement
                        | null;
                      if (!card || !container.contains(card)) continue;
                      const candidateId = Number(card.getAttribute("data-task-id"));
                      if (!Number.isNaN(candidateId) && canNestTaskUnder(tasks, task.id, candidateId)) {
                        return candidateId;
                      }
                      return null;
                    }
                    return null;
                  };
                  const onMove = (moveEvent: PointerEvent) => {
                    if (
                      !started &&
                      Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 6
                    ) {
                      started = true;
                      onTaskDragChange?.(task);
                    }
                    if (started && onSetTaskParent) {
                      const nextTarget = findSubtaskTarget(moveEvent.clientX, moveEvent.clientY);
                      if (nextTarget !== currentTargetId) {
                        currentTargetId = nextTarget;
                        setDragOverSubtaskTargetId(nextTarget);
                      }
                    }
                  };
                  const cleanup = () => {
                    window.removeEventListener("pointermove", onMove);
                    window.removeEventListener("pointerup", onUp);
                    window.removeEventListener("pointercancel", onUp);
                    if (activeDragCleanupRef.current === cleanup) {
                      activeDragCleanupRef.current = null;
                    }
                  };
                  const onUp = (upEvent: PointerEvent) => {
                    cleanup();
                    if (started) {
                      suppressClickRef.current = true;
                      window.setTimeout(() => {
                        suppressClickRef.current = false;
                      }, 0);
                      const dropTargetId = currentTargetId;
                      currentTargetId = null;
                      setDragOverSubtaskTargetId(null);
                      onTaskDragChange?.(null);
                      if (isPointInDeleteZone(upEvent.clientX, upEvent.clientY)) {
                        onTaskDragDelete?.(task);
                      } else if (
                        dropTargetId !== null &&
                        onSetTaskParent &&
                        canNestTaskUnder(tasks, task.id, dropTargetId)
                      ) {
                        setCollapsedIds((prev) => {
                          if (!prev.has(dropTargetId)) return prev;
                          const next = new Set(prev);
                          next.delete(dropTargetId);
                          return next;
                        });
                        void onSetTaskParent(task, dropTargetId);
                      }
                    }
                  };
                  activeDragCleanupRef.current = cleanup;
                  window.addEventListener("pointermove", onMove);
                  window.addEventListener("pointerup", onUp);
                  window.addEventListener("pointercancel", onUp);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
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
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </button>
                )}
                <button
                  type="button"
                  className={`task-check ${task.done ? "checked" : ""}`}
                  aria-label={task.done ? `Reopen ${task.title}` : `Complete ${task.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onToggleTaskDone(task);
                  }}
                >
                  {task.done && <Check size={11} strokeWidth={3} />}
                </button>
                <div className="task-body">
                  <div className="task-title" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {task.is_favorite && (
                      <Star size={11} fill="#D99A3B" color="#D99A3B" style={{ flexShrink: 0 }} />
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{task.title}</span>
                  </div>
                  {(task.due_date ||
                    task.estimate_minutes ||
                    task.subtasks.length > 0 ||
                    task.linked_events.length > 0 ||
                    (taskViewMode === "flat" && task.parent_task_title)) && (
                    <div className="task-meta tabular">
                      {task.due_date && <span>Due {task.due_date.slice(0, 10)}</span>}
                      {task.estimate_minutes ? (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                          <Clock size={10} />
                          {formatEstimate(task.estimate_minutes)}
                        </span>
                      ) : null}
                      {task.subtasks.length > 0 && (
                        <span>
                          {task.subtasks.filter((s) => s.done).length}/{task.subtasks.length}
                        </span>
                      )}
                      {task.linked_events.length > 0 && (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                          <Link2 size={10} />
                          {task.linked_events.length}
                        </span>
                      )}
                      {taskViewMode === "flat" && task.parent_task_title && (
                        <span>↳ {task.parent_task_title}</span>
                      )}
                    </div>
                  )}
                </div>
                {isSubtaskDropTarget && (
                  <span className="subtask-drop-hint subtask-drop-hint-compact" title="Drop to make subtask">
                    <CornerDownRight size={11} />
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon row-menu-trigger"
                  style={{ width: 20, height: 20, flexShrink: 0 }}
                  aria-label={`Actions for ${task.title}`}
                  title="Quick actions"
                  onClick={(e) => {
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    onTaskContextMenu(task, r.right, r.bottom);
                  }}
                >
                  <MoreVertical size={12} />
                </button>
              </div>
            );
          })}
          {orderedRows.length === 0 && (
            <div style={{ color: "var(--text-muted)", fontSize: 12.5, padding: "10px 4px" }}>
              No tasks here. Add one below or drag any task onto the calendar to time-block it.
            </div>
          )}
        </div>

        {parsedSidebarNlp && (
          <div className="nl-preview-chips" aria-label="Detected fields">
            {parsedSidebarNlp.chips.map((chip) => (
              <span key={`${chip.key}-${chip.label}`} className="chip nl-chip">
                {chip.label}
              </span>
            ))}
            <button
              type="button"
              className="chip nl-chip-dismiss"
              onClick={() => setNlpDismissed(true)}
            >
              Literal
            </button>
          </div>
        )}
        <form className="quick-add-form" onSubmit={handleAddTask}>
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder="Add a task... (tomorrow !high)"
            value={newTaskTitle}
            onChange={(e) => {
              setNewTaskTitle(e.target.value);
              setNlpDismissed(false);
            }}
            aria-label="New task title"
          />
          <button type="submit" className="btn btn-primary btn-icon" aria-label="Add task">
            <Plus size={15} />
          </button>
        </form>
      </div>

      {editingCal && (
        <div className="modal-backdrop" onClick={() => setEditingCal(null)}>
          <div
            ref={editCalModalRef}
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Edit calendar"
          >
            <div className="modal-header">
              <span>Edit calendar</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setEditingCal(null)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editCalName.trim()) return;
                await onUpdateCalendar(editingCal.id, editCalName.trim(), editCalColor);
                setEditingCal(null);
              }}
            >
              <div className="modal-body">
                <label className="field">
                  <span className="field-label">Calendar name</span>
                  <input
                    type="text"
                    className="input input-full"
                    value={editCalName}
                    onChange={(e) => setEditCalName(e.target.value)}
                    autoFocus
                    required
                  />
                </label>
                <div className="field">
                  <span className="field-label">Color</span>
                  <ColorSwatchRow selectedHex={editCalColor} onSelect={setEditCalColor} size={24} />
                </div>
                {confirmDeleteCal && (
                  <div className="preview-box" style={{ borderColor: "var(--danger)", color: "var(--danger)" }}>
                    Delete <strong>{editingCal.name}</strong> and all of its events permanently? Linked tasks will remain open in Vikunja, and share feeds will automatically drop this calendar.
                  </div>
                )}
              </div>
              <div className="modal-footer" style={{ justifyContent: "space-between" }}>
                {confirmDeleteCal ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      await onDeleteCalendar(editingCal.id);
                      setEditingCal(null);
                    }}
                  >
                    <Trash2 size={14} /> Confirm delete
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => setConfirmDeleteCal(true)}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn" onClick={() => setEditingCal(null)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary">
                    Save changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
}
