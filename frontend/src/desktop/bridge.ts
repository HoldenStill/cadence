export interface DesktopSettings {
  close_to_tray: boolean;
  quick_add_enabled: boolean;
  quick_add_shortcut: string;
  notifications_enabled: boolean;
  event_lead_minutes: number;
  task_due_reminders: boolean;
  notification_sound: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  auto_check_updates: boolean;
  auto_download_updates: boolean;
  local_auto_start: boolean;
  local_expose_caldav: boolean;
  local_expose_mcp: boolean;
  sync_interval_seconds: number;
}

export type ProfileKind = "remote" | "local";

export interface ServerProfile {
  id: string;
  name: string;
  kind: ProfileKind;
  url: string;
  allow_self_signed_tls: boolean;
  has_custom_headers: boolean;
  last_synced_at: string | null;
}

export interface ProfilesStore {
  active_profile_id: string | null;
  profiles: ServerProfile[];
}

export interface ConnectionTestResult {
  ok: boolean;
  status: number | null;
  latency_ms: number;
  message: string;
  normalized_url: string;
}

export interface ProxyResponse {
  ok: boolean;
  status: number;
  offline: boolean;
  unauthorized: boolean;
  body: unknown;
  error: string | null;
}

export interface SyncStatusSnapshot {
  online: boolean;
  syncing: boolean;
  pending: number;
  failed: number;
  auth_required: boolean;
  last_synced_at: string | null;
}

export interface OutboxItem {
  seq: number;
  op_id: string;
  method: string;
  path: string;
  body: unknown;
  op_type: string;
  entity_temp_id: string | null;
  entity_type: string | null;
  status: "pending" | "syncing" | "failed";
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncLogEntry {
  id: number;
  level: string;
  op_type: string;
  message: string;
  created_at: string;
}

export interface BundleStats {
  calendars: number;
  events: number;
  projects: number;
  labels: number;
  tasks: number;
}

export interface BackendPackTarget {
  target: string;
  filename: string;
  url: string;
  sha256: string;
  download_bytes: number;
  unpacked_bytes: number;
}

export interface BackendPackManifest {
  version: string;
  targets: BackendPackTarget[];
}

export interface LocalBackendStatus {
  installed: boolean;
  installed_version: string | null;
  state: "not_installed" | "stopped" | "starting" | "running" | "error";
  api_url: string | null;
  caldav_url: string | null;
  mcp_url: string | null;
  error: string | null;
  disk_bytes: number;
  pids: number[];
}

interface TauriWindowHandle {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
}

interface TauriGlobal {
  core: {
    invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event: {
    listen: <T>(
      event: string,
      handler: (ev: { payload: T }) => void,
    ) => Promise<() => void>;
  };
  window?: {
    getCurrentWindow: () => TauriWindowHandle;
  };
  dialog?: {
    open: (opts?: Record<string, unknown>) => Promise<string | string[] | null>;
    save: (opts?: Record<string, unknown>) => Promise<string | null>;
  };
  updater?: {
    check: () => Promise<{
      available: boolean;
      version?: string;
      body?: string;
      downloadAndInstall: () => Promise<void>;
    } | null>;
  };
}

function getTauri(): TauriGlobal | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { __TAURI__?: TauriGlobal };
  return w.__TAURI__?.core?.invoke ? w.__TAURI__ : null;
}

export function isTauriRuntime(): boolean {
  return getTauri() !== null;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const t = getTauri();
  if (!t) throw new Error("Not running inside Cadence Desktop");
  return t.core.invoke<T>(cmd, args);
}

export async function listenDesktop<T>(
  eventName: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  const t = getTauri();
  if (!t?.event?.listen) return () => {};
  return t.event.listen<T>(eventName, (ev) => handler(ev.payload));
}

export async function openFileDialog(filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  const t = getTauri();
  if (t?.dialog?.open) {
    const res = await t.dialog.open({ multiple: false, filters });
    return typeof res === "string" ? res : null;
  }
  const res = await invoke<string | null>("plugin:dialog|open", {
    options: { multiple: false, filters },
  });
  return res;
}

export async function saveFileDialog(defaultPath: string): Promise<string | null> {
  const t = getTauri();
  if (t?.dialog?.save) {
    return t.dialog.save({ defaultPath });
  }
  return invoke<string | null>("plugin:dialog|save", {
    options: { defaultPath },
  });
}

export const desktop = {
  getSettings: () => invoke<DesktopSettings>("get_desktop_settings"),
  saveSettings: (updates: DesktopSettings) =>
    invoke<DesktopSettings>("save_desktop_settings", { updates }),

  listProfiles: () => invoke<ProfilesStore>("list_profiles"),
  testConnection: (
    url: string,
    allow_self_signed_tls = false,
    custom_headers?: Record<string, string>,
  ) =>
    invoke<ConnectionTestResult>("test_server_connection", {
      url,
      allowSelfSignedTls: allow_self_signed_tls,
      customHeaders: custom_headers ?? null,
    }),
  upsertProfile: (args: {
    id?: string | null;
    name: string;
    kind: ProfileKind;
    url: string;
    allow_self_signed_tls: boolean;
    custom_headers?: Record<string, string>;
    activate: boolean;
  }) =>
    invoke<ProfilesStore>("upsert_profile", {
      id: args.id ?? null,
      name: args.name,
      kind: args.kind,
      url: args.url,
      allowSelfSignedTls: args.allow_self_signed_tls,
      customHeaders: args.custom_headers ?? null,
      activate: args.activate,
    }),
  switchProfile: (profileId: string) =>
    invoke<ProfilesStore>("switch_profile", { profileId }),
  deleteProfile: (profileId: string) =>
    invoke<ProfilesStore>("delete_profile", { profileId }),

  proxyRequest: (method: string, path: string, body?: unknown) =>
    invoke<ProxyResponse>("proxy_request", {
      method,
      path,
      body: body ?? null,
    }),

  cacheGetKv: <T>(key: string) => invoke<T | null>("cache_get_kv", { key }),
  cacheSetKv: (key: string, value: unknown) =>
    invoke<void>("cache_set_kv", { key, value }),
  cacheListTasks: <T>() => invoke<T[]>("cache_list_tasks"),
  cacheReplaceTasks: (tasks: unknown[]) =>
    invoke<void>("cache_replace_tasks", { tasks }),
  cacheUpsertTask: (id: number, task: unknown, isTemp: boolean) =>
    invoke<void>("cache_upsert_task", { id, task, isTemp }),
  cacheDeleteTask: (id: number) => invoke<void>("cache_delete_task", { id }),
  cacheListEvents: <T>() => invoke<T[]>("cache_list_events"),
  cacheUpsertEventsServer: (events: unknown[]) =>
    invoke<void>("cache_upsert_events_server", { events }),
  cacheUpsertEvent: (event: unknown, isTemp: boolean) =>
    invoke<void>("cache_upsert_event", { event, isTemp }),
  cacheDeleteEvent: (uid: string) => invoke<void>("cache_delete_event", { uid }),
  cacheClear: () => invoke<void>("cache_clear"),

  enqueueOutbox: (args: {
    method: string;
    path: string;
    body?: unknown;
    op_type: string;
    entity_temp_id?: string | null;
    entity_type?: string | null;
  }) =>
    invoke<boolean>("outbox_enqueue", {
      method: args.method,
      path: args.path,
      body: args.body ?? null,
      opType: args.op_type,
      entityTempId: args.entity_temp_id ?? null,
      entityType: args.entity_type ?? null,
    }),
  getSyncStatus: () => invoke<SyncStatusSnapshot>("get_sync_status"),
  listOutbox: () => invoke<OutboxItem[]>("list_outbox"),
  retryOutboxItem: (seq: number) => invoke<void>("retry_outbox_item", { seq }),
  discardOutboxItem: (seq: number) => invoke<void>("discard_outbox_item", { seq }),
  listSyncLogs: () => invoke<SyncLogEntry[]>("list_sync_logs"),
  triggerSync: () => invoke<void>("trigger_sync"),

  exportBundle: (outputPath: string) =>
    invoke<BundleStats>("export_profile_bundle", { outputPath }),
  importBundle: (inputPath: string) =>
    invoke<BundleStats>("import_profile_bundle", { inputPath }),

  getLocalBackendStatus: () => invoke<LocalBackendStatus>("get_local_backend_status"),
  fetchBackendPackInfo: () =>
    invoke<[BackendPackManifest, BackendPackTarget]>("fetch_backend_pack_info"),
  installBackendPack: () => invoke<LocalBackendStatus>("install_backend_pack"),
  importBackendPackArchive: (archivePath: string) =>
    invoke<LocalBackendStatus>("import_backend_pack_archive", { archivePath }),
  removeBackendPack: (deleteData: boolean) =>
    invoke<LocalBackendStatus>("remove_backend_pack", { deleteData }),
  startLocalBackend: () => invoke<LocalBackendStatus>("start_local_backend"),
  stopLocalBackend: () => invoke<LocalBackendStatus>("stop_local_backend"),
  getLocalBackendLogs: () => invoke<string[]>("get_local_backend_logs"),

  closeQuickAdd: () => invoke<void>("close_quick_add"),
  openMainWindow: () => invoke<void>("open_main_window"),

  minimizeWindow: async () => {
    const win = getTauri()?.window?.getCurrentWindow?.();
    if (win) await win.minimize();
  },
  toggleMaximizeWindow: async () => {
    const win = getTauri()?.window?.getCurrentWindow?.();
    if (win) await win.toggleMaximize();
  },
  isWindowMaximized: async () => {
    const win = getTauri()?.window?.getCurrentWindow?.();
    return win ? win.isMaximized() : false;
  },
  closeWindow: async () => {
    const win = getTauri()?.window?.getCurrentWindow?.();
    if (win) await win.close();
  },
  startDraggingWindow: async () => {
    const win = getTauri()?.window?.getCurrentWindow?.();
    if (win) await win.startDragging();
  },

  checkForUpdates: async () => {
    const t = getTauri();
    if (!t?.updater?.check) {
      throw new Error("Updater is only available in packaged desktop builds");
    }
    return t.updater.check();
  },
};

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}
