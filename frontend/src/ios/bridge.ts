import { isTauriRuntime, type ConnectionTestResult, type ProfilesStore } from "../desktop/bridge";

export type IosTabId = "calendar" | "tasks" | "search" | "settings";
export type HapticKind =
  | "light"
  | "medium"
  | "heavy"
  | "soft"
  | "rigid"
  | "selection"
  | "success"
  | "warning"
  | "error";

export interface IosSettings {
  notifications_enabled: boolean;
  event_lead_minutes: number;
  task_due_reminders: boolean;
  notification_sound: boolean;
  app_icon_badge: boolean;
  haptics_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  sync_interval_seconds: number;
}

export interface NativeTabItem {
  id: IosTabId;
  title: string;
  sfSymbol: string;
  selectedSfSymbol: string;
}

export const IOS_TABS: NativeTabItem[] = [
  { id: "calendar", title: "Calendar", sfSymbol: "calendar", selectedSfSymbol: "calendar" },
  { id: "tasks", title: "Tasks", sfSymbol: "checklist", selectedSfSymbol: "checklist" },
  { id: "search", title: "Search", sfSymbol: "magnifyingglass", selectedSfSymbol: "magnifyingglass" },
  { id: "settings", title: "Settings", sfSymbol: "gearshape", selectedSfSymbol: "gearshape.fill" },
];

interface TauriCore {
  core: {
    invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

function getCore(): TauriCore["core"] | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { __TAURI__?: TauriCore };
  return w.__TAURI__?.core?.invoke ? w.__TAURI__.core : null;
}

export function isNativeIosRuntime(): boolean {
  return isTauriRuntime() && getCore() !== null;
}

async function invokeCore<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = getCore();
  if (!core) throw new Error("Not running inside Cadence iOS");
  return core.invoke<T>(cmd, args);
}

let hapticsEnabledCache = true;

export function setHapticsEnabledCache(enabled: boolean): void {
  hapticsEnabledCache = enabled;
}

export const iosBridge = {
  getSettings: () => invokeCore<IosSettings>("get_ios_settings"),
  saveSettings: (updates: IosSettings) =>
    invokeCore<IosSettings>("save_ios_settings", { updates }),
  rescheduleNotifications: () =>
    invokeCore<void>("reschedule_ios_notifications"),

  listProfiles: () => invokeCore<ProfilesStore>("list_profiles"),
  testConnection: (
    url: string,
    allow_self_signed_tls = false,
    custom_headers?: Record<string, string>,
  ) =>
    invokeCore<ConnectionTestResult>("test_server_connection", {
      url,
      allowSelfSignedTls: allow_self_signed_tls,
      customHeaders: custom_headers ?? null,
    }),
  upsertProfile: (args: {
    id?: string | null;
    name: string;
    url: string;
    allow_self_signed_tls: boolean;
    custom_headers?: Record<string, string>;
    activate: boolean;
  }) =>
    invokeCore<ProfilesStore>("upsert_profile", {
      id: args.id ?? null,
      name: args.name,
      url: args.url,
      allowSelfSignedTls: args.allow_self_signed_tls,
      customHeaders: args.custom_headers ?? null,
      activate: args.activate,
    }),
  switchProfile: (profileId: string) =>
    invokeCore<ProfilesStore>("switch_profile", { profileId }),
  deleteProfile: (profileId: string) =>
    invokeCore<ProfilesStore>("delete_profile", { profileId }),

  configureTabBar: async (args: {
    tabs: NativeTabItem[];
    selectedId: IosTabId;
    accentHex: string;
    theme: "dark" | "light";
    visible: boolean;
  }): Promise<number> => {
    if (!isNativeIosRuntime()) return 0;
    try {
      const res = await invokeCore<{ height: number }>(
        "plugin:cadence-ios-native|configure_tab_bar",
        { args },
      );
      return res?.height ?? 0;
    } catch {
      return 0;
    }
  },

  setTabBarSelected: async (id: IosTabId): Promise<void> => {
    if (!isNativeIosRuntime()) return;
    await invokeCore("plugin:cadence-ios-native|set_tab_bar_selected", { id }).catch(() => {});
  },

  setTabBarVisible: async (visible: boolean): Promise<void> => {
    if (!isNativeIosRuntime()) return;
    await invokeCore("plugin:cadence-ios-native|set_tab_bar_visible", { visible }).catch(() => {});
  },

  setTabBarBadge: async (id: IosTabId, badge: string | null): Promise<void> => {
    if (!isNativeIosRuntime()) return;
    await invokeCore("plugin:cadence-ios-native|set_tab_bar_badge", { id, badge }).catch(() => {});
  },

  setAppearance: async (args: {
    theme: "dark" | "light";
    accentHex: string;
    backgroundHex: string;
  }): Promise<void> => {
    if (!isNativeIosRuntime()) return;
    await invokeCore("plugin:cadence-ios-native|set_appearance", args).catch(() => {});
  },

  haptic: (kind: HapticKind = "light"): void => {
    if (!hapticsEnabledCache || !isNativeIosRuntime()) return;
    void invokeCore("plugin:cadence-ios-native|haptic", { kind }).catch(() => {});
  },

  requestNotificationPermission: async (): Promise<boolean> => {
    if (!isNativeIosRuntime()) return false;
    try {
      const res = await invokeCore<{ granted: boolean }>(
        "plugin:cadence-ios-native|request_notification_permission",
      );
      return Boolean(res?.granted);
    } catch {
      return false;
    }
  },

  setAppBadge: async (count: number): Promise<void> => {
    if (!isNativeIosRuntime()) return;
    await invokeCore("plugin:cadence-ios-native|set_app_badge", { count }).catch(() => {});
  },
};
