use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, Runtime,
};
#[cfg(target_os = "ios")]
use tauri::plugin::PluginHandle;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_cadence_ios_native);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTabItem {
    pub id: String,
    pub title: String,
    pub sf_symbol: String,
    pub selected_sf_symbol: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureTabBarArgs {
    pub tabs: Vec<NativeTabItem>,
    pub selected_id: String,
    pub accent_hex: String,
    pub theme: String,
    pub visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetTabSelectedArgs {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetTabVisibleArgs {
    pub visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetTabBadgeArgs {
    pub id: String,
    pub badge: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAppearanceArgs {
    pub theme: String,
    pub accent_hex: String,
    pub background_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HapticArgs {
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionResult {
    pub granted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledNotificationItem {
    pub id: String,
    pub title: String,
    pub body: String,
    pub fire_at_unix_ms: i64,
    pub sound: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncNotificationsArgs {
    pub items: Vec<ScheduledNotificationItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAppBadgeArgs {
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBarMetrics {
    pub height: f64,
}

pub struct CadenceIosNative<R: Runtime> {
    #[cfg(target_os = "ios")]
    handle: PluginHandle<R>,
    #[cfg(not(target_os = "ios"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> CadenceIosNative<R> {
    pub fn configure_tab_bar(&self, args: ConfigureTabBarArgs) -> Result<TabBarMetrics, String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("configureTabBar", args)
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = args;
            Ok(TabBarMetrics { height: 0.0 })
        }
    }

    pub fn set_tab_bar_selected(&self, id: String) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("setTabBarSelected", SetTabSelectedArgs { id })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = id;
            Ok(())
        }
    }

    pub fn set_tab_bar_visible(&self, visible: bool) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("setTabBarVisible", SetTabVisibleArgs { visible })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = visible;
            Ok(())
        }
    }

    pub fn set_tab_bar_badge(&self, id: String, badge: Option<String>) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("setTabBarBadge", SetTabBadgeArgs { id, badge })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = (id, badge);
            Ok(())
        }
    }

    pub fn set_appearance(&self, args: SetAppearanceArgs) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("setAppearance", args)
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = args;
            Ok(())
        }
    }

    pub fn haptic(&self, kind: String) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("haptic", HapticArgs { kind })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = kind;
            Ok(())
        }
    }

    pub fn request_notification_permission(&self) -> Result<PermissionResult, String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("requestNotificationPermission", ())
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            Ok(PermissionResult { granted: false })
        }
    }

    pub fn sync_notifications(&self, items: Vec<ScheduledNotificationItem>) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("syncNotifications", SyncNotificationsArgs { items })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = items;
            Ok(())
        }
    }

    pub fn set_app_badge(&self, count: i64) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            return self
                .handle
                .run_mobile_plugin("setAppBadge", SetAppBadgeArgs { count })
                .map_err(|e| e.to_string());
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = count;
            Ok(())
        }
    }
}

pub trait CadenceIosNativeExt<R: Runtime> {
    fn cadence_ios_native(&self) -> &CadenceIosNative<R>;
}

impl<R: Runtime, T: Manager<R>> CadenceIosNativeExt<R> for T {
    fn cadence_ios_native(&self) -> &CadenceIosNative<R> {
        self.state::<CadenceIosNative<R>>().inner()
    }
}

#[tauri::command]
fn configure_tab_bar<R: Runtime>(
    app: AppHandle<R>,
    args: ConfigureTabBarArgs,
) -> Result<TabBarMetrics, String> {
    app.cadence_ios_native().configure_tab_bar(args)
}

#[tauri::command]
fn set_tab_bar_selected<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    app.cadence_ios_native().set_tab_bar_selected(id)
}

#[tauri::command]
fn set_tab_bar_visible<R: Runtime>(app: AppHandle<R>, visible: bool) -> Result<(), String> {
    app.cadence_ios_native().set_tab_bar_visible(visible)
}

#[tauri::command]
fn set_tab_bar_badge<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    badge: Option<String>,
) -> Result<(), String> {
    app.cadence_ios_native().set_tab_bar_badge(id, badge)
}

#[tauri::command]
fn set_appearance<R: Runtime>(
    app: AppHandle<R>,
    theme: String,
    accent_hex: String,
    background_hex: String,
) -> Result<(), String> {
    app.cadence_ios_native().set_appearance(SetAppearanceArgs {
        theme,
        accent_hex,
        background_hex,
    })
}

#[tauri::command]
fn haptic<R: Runtime>(app: AppHandle<R>, kind: String) -> Result<(), String> {
    app.cadence_ios_native().haptic(kind)
}

#[tauri::command]
fn request_notification_permission<R: Runtime>(
    app: AppHandle<R>,
) -> Result<PermissionResult, String> {
    app.cadence_ios_native().request_notification_permission()
}

#[tauri::command]
fn sync_notifications<R: Runtime>(
    app: AppHandle<R>,
    items: Vec<ScheduledNotificationItem>,
) -> Result<(), String> {
    app.cadence_ios_native().sync_notifications(items)
}

#[tauri::command]
fn set_app_badge<R: Runtime>(app: AppHandle<R>, count: i64) -> Result<(), String> {
    app.cadence_ios_native().set_app_badge(count)
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("cadence-ios-native")
        .invoke_handler(tauri::generate_handler![
            configure_tab_bar,
            set_tab_bar_selected,
            set_tab_bar_visible,
            set_tab_bar_badge,
            set_appearance,
            haptic,
            request_notification_permission,
            sync_notifications,
            set_app_badge,
        ])
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            {
                let handle = api.register_ios_plugin(init_plugin_cadence_ios_native)?;
                app.manage(CadenceIosNative { handle });
            }
            #[cfg(not(target_os = "ios"))]
            {
                let _ = api;
                app.manage(CadenceIosNative::<R> {
                    _marker: std::marker::PhantomData,
                });
            }
            Ok(())
        })
        .build()
}

pub fn sync_notifications_from_rust<R: Runtime>(
    app: &AppHandle<R>,
    items: Vec<ScheduledNotificationItem>,
) {
    let _ = app.cadence_ios_native().sync_notifications(items);
}
