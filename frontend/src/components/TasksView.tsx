import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  FolderKanban,
  Inbox,
  Kanban,
  List,
  ListChecks,
  Plus,
  Repeat,
  Search,
  Star,
  Tag,
  Trash2,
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

interface TasksViewProps {
  tasks: TaskItem[];
  projects: ProjectInfo[];
  labels: LabelItem[];
  onRefreshAll: () => Promise<void>;
  onSelectTask: (task: TaskItem) => void;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onToggleFavorite: (task: TaskItem) => Promise<void>;
  onScheduleTask: (task: TaskItem) => Promise<void>;
  onRequestDeleteTask: (task: TaskItem) => void;
  notify: (msg: string) => void;
}

function getTodayStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function TasksView({
  tasks,
  projects,
  labels,
  onRefreshAll,
  onSelectTask,
  onToggleTaskDone,
  onToggleFavorite,
  onScheduleTask,
  onRequestDeleteTask,
  notify,
}: TasksViewProps) {
  const [navMode, setNavMode] = useState<
    | { kind: "smart"; key: SmartListKey }
    | { kind: "project"; projectId: number }
    | { kind: "label"; labelId: number }
  >({ kind: "smart", key: "all" });

  const [layout, setLayout] = useState<TasksLayoutMode>("list");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<TaskSortKey>("due_date");
  const [groupBy, setGroupBy] = useState<TaskGroupKey>("none");
  const [quickTitle, setQuickTitle] = useState("");

  // Project/Label inline creation
  const [addingProject, setAddingProject] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjColor, setNewProjColor] = useState<string>(EVENT_PALETTE[0].hex);
  const [addingLabel, setAddingLabel] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState<string>(EVENT_PALETTE[1].hex);

  // Kanban buckets for active project
  const [buckets, setBuckets] = useState<BucketItem[]>([]);
  const [newBucketTitle, setNewBucketTitle] = useState("");
  const [draggedTaskId, setDraggedTaskId] = useState<number | null>(null);

  const today = useMemo(() => getTodayStr(), []);
  const inboxProject = projects.find((p) => p.title.toLowerCase() === "inbox") || projects[0];
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const activeProjectId =
    navMode.kind === "project"
      ? navMode.projectId
      : navMode.kind === "smart" && navMode.key === "inbox" && inboxProject
        ? inboxProject.id
        : null;

  useEffect(() => {
    if (layout !== "kanban" || !activeProjectId) {
      setBuckets([]);
      return;
    }
    api
      .listProjectBuckets(activeProjectId)
      .then(setBuckets)
      .catch(() => setBuckets([]));
  }, [layout, activeProjectId]);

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
      if (sortBy === "priority") return (b.priority || 0) - (a.priority || 0);
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "created") return (b.created || "").localeCompare(a.created || "");
      const ad = a.due_date || "9999-99-99";
      const bd = b.due_date || "9999-99-99";
      return ad.localeCompare(bd);
    });
  }, [tasks, navMode, inboxProject, today, search, sortBy]);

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

  async function handleQuickAdd(e: FormEvent) {
    e.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed) return;
    setQuickTitle("");
    await api.createTask({
      title: trimmed,
      project_id: activeProjectId,
      due_date: navMode.kind === "smart" && navMode.key === "today" ? today : null,
      is_favorite: navMode.kind === "smart" && navMode.key === "favorites",
      label_ids: navMode.kind === "label" ? [navMode.labelId] : undefined,
    });
    await onRefreshAll();
    notify("Task added");
  }

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    const name = newProjName.trim();
    if (!name) return;
    const created = await api.createProject({ title: name, hex_color: newProjColor });
    setNewProjName("");
    setAddingProject(false);
    await onRefreshAll();
    setNavMode({ kind: "project", projectId: created.id });
    notify(`Created project "${created.title}"`);
  }

  async function handleDeleteProject(proj: ProjectInfo) {
    await api.deleteProject(proj.id);
    if (navMode.kind === "project" && navMode.projectId === proj.id) {
      setNavMode({ kind: "smart", key: "all" });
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
      setNavMode({ kind: "smart", key: "all" });
    }
    await onRefreshAll();
    notify(`Deleted label "${lbl.title}"`);
  }

  async function handleAddBucket(e: FormEvent) {
    e.preventDefault();
    if (!activeProjectId || !newBucketTitle.trim()) return;
    await api.createProjectBucket(activeProjectId, newBucketTitle.trim());
    setNewBucketTitle("");
    const updated = await api.listProjectBuckets(activeProjectId);
    setBuckets(updated);
    notify("Column added");
  }

  async function handleDropOnBucket(bucket: BucketItem) {
    if (!draggedTaskId) return;
    const taskId = draggedTaskId;
    setDraggedTaskId(null);
    await api.updateTask(taskId, {
      bucket_id: bucket.id,
      done: bucket.is_done_bucket ? true : undefined,
    });
    await onRefreshAll();
    notify(`Moved to ${bucket.title}`);
  }

  return (
    <div className="tasks-suite">
      <aside className="tasks-nav">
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
                onClick={() => setNavMode({ kind: "smart", key })}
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
                className={`nav-row ${navMode.kind === "project" && navMode.projectId === p.id ? "active" : ""}`}
                onClick={() => setNavMode({ kind: "project", projectId: p.id })}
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
                onClick={() => setNavMode({ kind: "label", labelId: lbl.id })}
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
        <div className="tasks-toolbar">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 650, letterSpacing: "-0.02em" }}>
              {headerTitle}
            </h2>
            <span className="nav-count tabular">{filteredTasks.length}</span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
              <option value="due_date">Sort: Due date</option>
              <option value="priority">Sort: Priority</option>
              <option value="title">Sort: Title</option>
              <option value="created">Sort: Created</option>
            </select>

            {layout === "list" && (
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
            )}

            <div className="segmented" role="tablist" aria-label="Task layout">
              <button
                type="button"
                className={layout === "list" ? "active" : ""}
                onClick={() => setLayout("list")}
              >
                <List size={13} /> List
              </button>
              <button
                type="button"
                className={layout === "kanban" ? "active" : ""}
                onClick={() => setLayout("kanban")}
              >
                <Kanban size={13} /> Board
              </button>
            </div>
          </div>
        </div>

        <form className="tasks-quick-bar" onSubmit={handleQuickAdd}>
          <Plus size={15} style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            placeholder={`Add a task to ${headerTitle}...`}
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" style={{ height: 28 }}>
            Add task
          </button>
        </form>

        {layout === "kanban" ? (
          activeProjectId ? (
            <div className="kanban-board">
              {buckets.map((bucket, idx) => {
                const colTasks = filteredTasks.filter((t) =>
                  t.bucket_id ? t.bucket_id === bucket.id : idx === 0,
                );
                return (
                  <div
                    key={bucket.id}
                    className="kanban-col"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => void handleDropOnBucket(bucket)}
                  >
                    <div className="kanban-col-header">
                      <span>{bucket.title}</span>
                      <span className="nav-count tabular">{colTasks.length}</span>
                    </div>
                    <div className="kanban-col-body">
                      {colTasks.map((task) => (
                        <div
                          key={task.id}
                          className="kanban-card"
                          draggable
                          onDragStart={() => setDraggedTaskId(task.id)}
                          onClick={() => onSelectTask(task)}
                        >
                          <div style={{ display: "flex", alignItems: "flex-start", gap: 7 }}>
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
                          </div>
                        </div>
                      ))}
                    </div>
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
            </div>
          ) : (
            <div className="empty-state">
              <FolderKanban size={28} style={{ opacity: 0.5 }} />
              <div>Select a specific project (or Inbox) on the left to use its Kanban board.</div>
            </div>
          )
        ) : (
          <div className="tasks-list-scroll">
            {groupedTasks.map((group) => (
              <div key={group.key} className="task-group">
                {group.title && (
                  <div className="task-group-header">
                    <span>{group.title}</span>
                    <span className="nav-count tabular">{group.items.length}</span>
                  </div>
                )}
                {group.items.map((task) => {
                  const dueStr = task.due_date?.slice(0, 10);
                  const isOverdue = Boolean(dueStr && !task.done && dueStr < today);
                  const prio = PRIORITY_LABELS[task.priority] || PRIORITY_LABELS[0];
                  const proj = projectMap.get(task.project_id);
                  const repeatLabel = describeTaskRepeat(task.repeat_after, task.repeat_mode);
                  return (
                    <div
                      key={task.id}
                      className={`task-row ${task.done ? "done" : ""}`}
                      onClick={() => onSelectTask(task)}
                    >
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
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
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
}
