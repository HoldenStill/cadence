mod db;
mod local_backend;
mod profiles;
mod proxy;
mod reminders;
mod settings;
mod sync;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod tray;

use chrono::Utc;
use db::{OutboxItem, ProfileDb, SyncLogEntry};
use local_backend::{BackendPackManifest, BackendPackTarget, LocalBackendManager, LocalBackendStatus};
use profiles::{
    delete_profile_secrets, load_profiles, new_profile_id, normalize_base_url, profile_db_path,
    save_profiles, set_custom_headers, ProfileKind, ProfilesStore, ServerProfile,
};
use proxy::{forward_request, test_connection, ConnectionTestResult, ProxyResponse};
use serde_json::Value;
use settings::{load_settings, save_settings, DesktopSettings};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sync::{export_bundle, import_bundle, replay_outbox, BundleStats, SyncStatusSnapshot};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{RunEvent, WindowEvent};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub struct AppState {
    pub app_data_dir: PathBuf,
    pub settings: Mutex<DesktopSettings>,
    pub profiles: Mutex<ProfilesStore>,
    pub active_db: Mutex<Option<Arc<ProfileDb>>>,
    pub sync_state: Mutex<SyncStatusSnapshot>,
    pub local_backend: Arc<LocalBackendManager>,
    pub sync_notify: Arc<tokio::sync::Notify>,
}

impl AppState {
    pub fn open_active_db(&self) -> Option<Arc<ProfileDb>> {
        let profile_id = self
            .profiles
            .lock()
            .ok()?
            .active_profile_id
            .clone()?;
        if let Ok(mut guard) = self.active_db.lock() {
            if let Some(existing) = guard.as_ref() {
                return Some(existing.clone());
            }
            let path = profile_db_path(&self.app_data_dir, &profile_id);
            if let Ok(db) = ProfileDb::open(&path) {
                let arc = Arc::new(db);
                *guard = Some(arc.clone());
                return Some(arc);
            }
        }
        None
    }

    pub fn active_profile(&self) -> Option<ServerProfile> {
        self.profiles.lock().ok()?.active_profile().cloned()
    }

    pub fn emit_sync_status(&self, app: &AppHandle) {
        let counts = self
            .open_active_db()
            .and_then(|db| db.outbox_counts().ok())
            .unwrap_or(db::SyncCounts {
                pending: 0,
                failed: 0,
            });
        let snapshot = if let Ok(mut s) = self.sync_state.lock() {
            s.pending = counts.pending;
            s.failed = counts.failed;
            s.clone()
        } else {
            return;
        };
        let _ = app.emit("sync:status", &snapshot);
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn reregister_shortcut(app: &AppHandle, settings: &DesktopSettings) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if settings.quick_add_enabled && !settings.quick_add_shortcut.trim().is_empty() {
        let shortcut = settings.quick_add_shortcut.clone();
        gs.on_shortcut(shortcut.as_str(), |app_handle, _sc, event| {
            if event.state == ShortcutState::Pressed {
                tray::toggle_quick_add_window(app_handle);
            }
        })
        .map_err(|e| format!("Invalid shortcut '{shortcut}': {e}"))?;
    }
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn reregister_shortcut(_app: &AppHandle, _settings: &DesktopSettings) -> Result<(), String> {
    Ok(())
}

// --- Settings IPC ---
#[tauri::command]
fn get_desktop_settings(state: State<AppState>) -> DesktopSettings {
    state.settings.lock().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
fn save_desktop_settings(
    app: AppHandle,
    state: State<AppState>,
    updates: DesktopSettings,
) -> Result<DesktopSettings, String> {
    reregister_shortcut(&app, &updates)?;
    save_settings(&state.app_data_dir, &updates)?;
    if let Ok(mut s) = state.settings.lock() {
        *s = updates.clone();
    }
    state.sync_notify.notify_one();
    Ok(updates)
}

// --- Profiles IPC ---
#[tauri::command]
fn list_profiles(state: State<AppState>) -> ProfilesStore {
    state.profiles.lock().map(|p| p.clone()).unwrap_or_default()
}

#[tauri::command]
async fn test_server_connection(
    url: String,
    allow_self_signed_tls: bool,
    custom_headers: Option<HashMap<String, String>>,
) -> ConnectionTestResult {
    test_connection(&url, allow_self_signed_tls, custom_headers).await
}

#[tauri::command]
fn upsert_profile(
    app: AppHandle,
    state: State<AppState>,
    id: Option<String>,
    name: String,
    kind: ProfileKind,
    url: String,
    allow_self_signed_tls: bool,
    custom_headers: Option<HashMap<String, String>>,
    activate: bool,
) -> Result<ProfilesStore, String> {
    let normalized = if kind == ProfileKind::Local {
        url.trim().trim_end_matches('/').to_string()
    } else {
        normalize_base_url(&url)?
    };

    let pid = id.unwrap_or_else(new_profile_id);
    let mut has_headers = false;
    if let Some(hdrs) = custom_headers {
        has_headers = !hdrs.is_empty();
        set_custom_headers(&pid, &hdrs)?;
    }

    let store_snapshot = {
        let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
        if let Some(existing) = store.profiles.iter_mut().find(|p| p.id == pid) {
            existing.name = name;
            existing.kind = kind.clone();
            existing.url = normalized;
            existing.allow_self_signed_tls = allow_self_signed_tls;
            existing.has_custom_headers = has_headers || existing.has_custom_headers;
        } else {
            store.profiles.push(ServerProfile {
                id: pid.clone(),
                name,
                kind: kind.clone(),
                url: normalized,
                allow_self_signed_tls,
                has_custom_headers: has_headers,
                last_synced_at: None,
            });
        }
        if activate || store.active_profile_id.is_none() {
            store.active_profile_id = Some(pid.clone());
        }
        save_profiles(&state.app_data_dir, &store)?;
        store.clone()
    };

    if activate || store_snapshot.active_profile_id.as_deref() == Some(pid.as_str()) {
        if let Ok(mut db_guard) = state.active_db.lock() {
            *db_guard = None;
        }
        let _ = state.open_active_db();
        if kind != ProfileKind::Local {
            state.local_backend.stop();
        }
        state.emit_sync_status(&app);
        let _ = app.emit("profile:changed", &store_snapshot);
    }

    Ok(store_snapshot)
}

#[tauri::command]
async fn switch_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<ProfilesStore, String> {
    let target = {
        let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
        let found = store
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
            .ok_or_else(|| "Profile not found".to_string())?;
        store.active_profile_id = Some(profile_id);
        save_profiles(&state.app_data_dir, &store)?;
        found
    };

    // Always fully stop local backend when switching to any remote profile to free RAM!
    if target.kind == ProfileKind::Remote {
        state.local_backend.stop();
    } else if target.kind == ProfileKind::Local {
        let cfg = state.settings.lock().map(|s| s.clone()).unwrap_or_default();
        let st = state.local_backend.start(&cfg).await?;
        if let Some(api_url) = st.api_url {
            if let Ok(mut store) = state.profiles.lock() {
                if let Some(p) = store.profiles.iter_mut().find(|p| p.id == target.id) {
                    p.url = api_url;
                }
                let _ = save_profiles(&state.app_data_dir, &store);
            }
        }
    }

    if let Ok(mut db_guard) = state.active_db.lock() {
        *db_guard = None;
    }
    let _ = state.open_active_db();
    state.emit_sync_status(&app);
    state.sync_notify.notify_one();

    let snapshot = state.profiles.lock().map(|s| s.clone()).unwrap_or_default();
    let _ = app.emit("profile:changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
fn delete_profile(
    app: AppHandle,
    state: State<AppState>,
    profile_id: String,
) -> Result<ProfilesStore, String> {
    let snapshot = {
        let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
        let was_active = store.active_profile_id.as_deref() == Some(profile_id.as_str());
        store.profiles.retain(|p| p.id != profile_id);
        if was_active {
            store.active_profile_id = store.profiles.first().map(|p| p.id.clone());
            if let Ok(mut db_guard) = state.active_db.lock() {
                *db_guard = None;
            }
        }
        save_profiles(&state.app_data_dir, &store)?;
        store.clone()
    };
    delete_profile_secrets(&profile_id);
    let _ = std::fs::remove_file(profile_db_path(&state.app_data_dir, &profile_id));
    state.emit_sync_status(&app);
    let _ = app.emit("profile:changed", &snapshot);
    Ok(snapshot)
}

// --- HTTP Proxy IPC ---
#[tauri::command]
async fn proxy_request(
    app: AppHandle,
    state: State<'_, AppState>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<ProxyResponse, String> {
    let profile = state
        .active_profile()
        .ok_or_else(|| "No active server profile configured".to_string())?;
    let resp = forward_request(&profile, &method, &path, body).await;

    if let Ok(mut s) = state.sync_state.lock() {
        s.online = !resp.offline;
        if resp.unauthorized && !path.starts_with("/api/auth/") {
            s.auth_required = true;
        } else if resp.ok && path.starts_with("/api/auth/login") {
            s.auth_required = false;
        }
    }
    state.emit_sync_status(&app);
    Ok(resp)
}

// --- Offline Cache & Outbox IPC ---
#[tauri::command]
fn cache_get_kv(state: State<AppState>, key: String) -> Result<Option<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(None);
    };
    db.kv_get(&key)
}

#[tauri::command]
fn cache_set_kv(state: State<AppState>, key: String, value: Value) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.kv_set(&key, &value)
}

#[tauri::command]
fn cache_list_tasks(state: State<AppState>) -> Result<Vec<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_tasks()
}

#[tauri::command]
fn cache_replace_tasks(state: State<AppState>, tasks: Vec<Value>) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.replace_tasks_from_server(&tasks)
}

#[tauri::command]
fn cache_upsert_task(
    state: State<AppState>,
    id: i64,
    task: Value,
    is_temp: bool,
) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_task(id, &task, is_temp)
}

#[tauri::command]
fn cache_delete_task(state: State<AppState>, id: i64) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.delete_task(id)
}

#[tauri::command]
fn cache_list_events(state: State<AppState>) -> Result<Vec<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_events()
}

#[tauri::command]
fn cache_upsert_events_server(state: State<AppState>, events: Vec<Value>) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_events_from_server(&events)
}

#[tauri::command]
fn cache_upsert_event(state: State<AppState>, event: Value, is_temp: bool) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_event(&event, is_temp)
}

#[tauri::command]
fn cache_delete_event(state: State<AppState>, uid: String) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.delete_event_by_uid(&uid)
}

#[tauri::command]
fn cache_clear(state: State<AppState>) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.clear_cache()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn outbox_enqueue(
    app: AppHandle,
    state: State<AppState>,
    method: String,
    path: String,
    body: Option<Value>,
    op_type: String,
    entity_temp_id: Option<String>,
    entity_type: Option<String>,
) -> Result<bool, String> {
    let db = state
        .open_active_db()
        .ok_or_else(|| "No active profile database".to_string())?;
    // Coalesce deleting a temp item that never reached the server
    if method.eq_ignore_ascii_case("DELETE") {
        if let Some(tid) = entity_temp_id.as_deref() {
            if db.coalesce_delete_temp(tid)? {
                state.emit_sync_status(&app);
                return Ok(true);
            }
        }
    }
    let op_id = uuid::Uuid::new_v4().to_string();
    db.enqueue_outbox(
        &op_id,
        &method,
        &path,
        body.as_ref(),
        &op_type,
        entity_temp_id.as_deref(),
        entity_type.as_deref(),
    )?;
    state.emit_sync_status(&app);
    state.sync_notify.notify_one();
    Ok(true)
}

#[tauri::command]
fn get_sync_status(state: State<AppState>) -> SyncStatusSnapshot {
    let counts = state
        .open_active_db()
        .and_then(|db| db.outbox_counts().ok())
        .unwrap_or(db::SyncCounts {
            pending: 0,
            failed: 0,
        });
    let mut snap = state
        .sync_state
        .lock()
        .map(|s| s.clone())
        .unwrap_or(SyncStatusSnapshot {
            online: true,
            syncing: false,
            pending: 0,
            failed: 0,
            auth_required: false,
            last_synced_at: None,
        });
    snap.pending = counts.pending;
    snap.failed = counts.failed;
    snap
}

#[tauri::command]
fn list_outbox(state: State<AppState>) -> Result<Vec<OutboxItem>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_outbox()
}

#[tauri::command]
fn retry_outbox_item(app: AppHandle, state: State<AppState>, seq: i64) -> Result<(), String> {
    if let Some(db) = state.open_active_db() {
        db.retry_outbox_item(seq)?;
    }
    state.emit_sync_status(&app);
    state.sync_notify.notify_one();
    Ok(())
}

#[tauri::command]
fn discard_outbox_item(app: AppHandle, state: State<AppState>, seq: i64) -> Result<(), String> {
    if let Some(db) = state.open_active_db() {
        db.remove_outbox_item(seq)?;
    }
    state.emit_sync_status(&app);
    Ok(())
}

#[tauri::command]
fn list_sync_logs(state: State<AppState>) -> Result<Vec<SyncLogEntry>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_logs(100)
}

#[tauri::command]
fn trigger_sync(state: State<AppState>) {
    state.sync_notify.notify_one();
}

// --- Export / Import Bundle IPC ---
#[tauri::command]
fn export_profile_bundle(state: State<AppState>, output_path: String) -> Result<BundleStats, String> {
    let profile = state
        .active_profile()
        .ok_or_else(|| "No active profile".to_string())?;
    let db = state
        .open_active_db()
        .ok_or_else(|| "No active profile db".to_string())?;
    export_bundle(&profile.name, &db, &PathBuf::from(output_path))
}

#[tauri::command]
async fn import_profile_bundle(
    state: State<'_, AppState>,
    input_path: String,
) -> Result<BundleStats, String> {
    let profile = state
        .active_profile()
        .ok_or_else(|| "No active profile".to_string())?;
    import_bundle(&profile, &PathBuf::from(input_path)).await
}

// --- Opt-In Local Backend IPC ---
#[tauri::command]
fn get_local_backend_status(state: State<AppState>) -> LocalBackendStatus {
    state.local_backend.status()
}

#[tauri::command]
async fn fetch_backend_pack_info(
    state: State<'_, AppState>,
) -> Result<(BackendPackManifest, BackendPackTarget), String> {
    state.local_backend.fetch_manifest().await
}

#[tauri::command]
async fn install_backend_pack(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalBackendStatus, String> {
    state.local_backend.install_from_release(&app).await
}

#[tauri::command]
fn import_backend_pack_archive(
    state: State<AppState>,
    archive_path: String,
) -> Result<LocalBackendStatus, String> {
    state
        .local_backend
        .install_from_local_archive(&PathBuf::from(archive_path))
}

#[tauri::command]
fn remove_backend_pack(
    state: State<AppState>,
    delete_data: bool,
) -> Result<LocalBackendStatus, String> {
    state.local_backend.remove_pack(delete_data)
}

#[tauri::command]
async fn start_local_backend(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalBackendStatus, String> {
    let cfg = state.settings.lock().map(|s| s.clone()).unwrap_or_default();
    let status = state.local_backend.start(&cfg).await?;
    if let Some(ref api_url) = status.api_url {
        // Ensure a Local profile exists and activate it cleanly
        let local_id = {
            let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
            let id = if let Some(existing) = store.profiles.iter_mut().find(|p| p.kind == ProfileKind::Local) {
                existing.url = api_url.clone();
                existing.id.clone()
            } else {
                let id = new_profile_id();
                store.profiles.push(ServerProfile {
                    id: id.clone(),
                    name: "Local (Offline Standalone)".to_string(),
                    kind: ProfileKind::Local,
                    url: api_url.clone(),
                    allow_self_signed_tls: false,
                    has_custom_headers: false,
                    last_synced_at: None,
                });
                id
            };
            store.active_profile_id = Some(id.clone());
            save_profiles(&state.app_data_dir, &store)?;
            id
        };
        if let Ok(mut db_guard) = state.active_db.lock() {
            *db_guard = None;
        }
        let _ = state.open_active_db();
        let snap = state.profiles.lock().map(|s| s.clone()).unwrap_or_default();
        let _ = app.emit("profile:changed", &snap);
        let _ = local_id;
    }
    Ok(status)
}

#[tauri::command]
fn stop_local_backend(state: State<AppState>) -> LocalBackendStatus {
    state.local_backend.stop();
    state.local_backend.status()
}

#[tauri::command]
fn get_local_backend_logs(state: State<AppState>) -> Vec<String> {
    state.local_backend.logs()
}

// --- Window IPC ---
#[tauri::command]
fn close_quick_add(app: AppHandle) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if let Some(win) = app.get_webview_window("quickadd") {
        let _ = win.destroy();
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = app;
}

#[tauri::command]
fn open_main_window(app: AppHandle) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    tray::show_or_create_main_window(&app);
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = app;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                tray::show_or_create_main_window(app);
            }));
    }

    let app = builder
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve app data dir");
            let _ = std::fs::create_dir_all(&app_data_dir);

            let loaded_settings = load_settings(&app_data_dir);
            let loaded_profiles = load_profiles(&app_data_dir);
            let local_backend = Arc::new(LocalBackendManager::new(app_data_dir.clone()));
            let sync_notify = Arc::new(tokio::sync::Notify::new());

            let state = AppState {
                app_data_dir: app_data_dir.clone(),
                settings: Mutex::new(loaded_settings.clone()),
                profiles: Mutex::new(loaded_profiles),
                active_db: Mutex::new(None),
                sync_state: Mutex::new(SyncStatusSnapshot {
                    online: true,
                    syncing: false,
                    pending: 0,
                    failed: 0,
                    auth_required: false,
                    last_synced_at: None,
                }),
                local_backend: local_backend.clone(),
                sync_notify: sync_notify.clone(),
            };
            let _ = state.open_active_db();
            app.manage(state);

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let _ = tray::build_tray(app.handle());
                let _ = reregister_shortcut(app.handle(), &loaded_settings);
            }

            // Background sync loop (honors configurable sync_interval_seconds; 0 = manual only)
            let sync_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let interval_secs = sync_handle
                        .state::<AppState>()
                        .settings
                        .lock()
                        .map(|s| s.sync_interval_seconds)
                        .unwrap_or(45);
                    if interval_secs == 0 {
                        sync_notify.notified().await;
                    } else {
                        tokio::select! {
                            _ = sync_notify.notified() => {}
                            _ = tokio::time::sleep(Duration::from_secs(interval_secs as u64)) => {}
                        }
                    }
                    let st = sync_handle.state::<AppState>();
                    let (Some(profile), Some(db)) = (st.active_profile(), st.open_active_db()) else {
                        continue;
                    };
                    let pending = db.outbox_counts().map(|c| c.pending).unwrap_or(0);
                    if pending == 0 {
                        continue;
                    }
                    if let Ok(mut s) = st.sync_state.lock() {
                        s.syncing = true;
                    }
                    st.emit_sync_status(&sync_handle);

                    let outcome = replay_outbox(&profile, &db).await;
                    if let Ok(mut s) = st.sync_state.lock() {
                        s.syncing = false;
                        s.online = outcome.online;
                        s.auth_required = outcome.auth_required;
                        if outcome.synced_count > 0 {
                            s.last_synced_at = Some(Utc::now().to_rfc3339());
                        }
                    }
                    st.emit_sync_status(&sync_handle);
                    if outcome.synced_count > 0 {
                        let _ = sync_handle.emit("sync:replayed", outcome.synced_count);
                    }
                    if outcome.failed_count > 0 {
                        let _ = sync_handle.emit("sync:failed", outcome.failed_count);
                    }
                }
            });

            // Background reminder scheduler (works even when main window is destroyed!)
            let rem_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    let st = rem_handle.state::<AppState>();
                    if let Some(db) = st.open_active_db() {
                        let cfg = st.settings.lock().map(|s| s.clone()).unwrap_or_default();
                        reminders::check_and_fire_reminders(&rem_handle, &db, &cfg);
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let close_to_tray = window
                        .app_handle()
                        .state::<AppState>()
                        .settings
                        .lock()
                        .map(|s| s.close_to_tray)
                        .unwrap_or(true);
                    if close_to_tray {
                        // Destroy main WebView window completely so idle RAM drops to ~5-10 MB!
                        api.prevent_close();
                        let _ = window.destroy();
                    }
                }
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_settings,
            save_desktop_settings,
            list_profiles,
            test_server_connection,
            upsert_profile,
            switch_profile,
            delete_profile,
            proxy_request,
            cache_get_kv,
            cache_set_kv,
            cache_list_tasks,
            cache_replace_tasks,
            cache_upsert_task,
            cache_delete_task,
            cache_list_events,
            cache_upsert_events_server,
            cache_upsert_event,
            cache_delete_event,
            cache_clear,
            outbox_enqueue,
            get_sync_status,
            list_outbox,
            retry_outbox_item,
            discard_outbox_item,
            list_sync_logs,
            trigger_sync,
            export_profile_bundle,
            import_profile_bundle,
            get_local_backend_status,
            fetch_backend_pack_info,
            install_backend_pack,
            import_backend_pack_archive,
            remove_backend_pack,
            start_local_backend,
            stop_local_backend,
            get_local_backend_logs,
            close_quick_add,
            open_main_window,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Cadence desktop");

    app.run(|app_handle, event| {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let RunEvent::ExitRequested { api, code, .. } = &event {
            let st = app_handle.state::<AppState>();
            let close_to_tray = st
                .settings
                .lock()
                .map(|s| s.close_to_tray)
                .unwrap_or(true);
            // Keep background tray process alive when the last window is destroyed,
            // but allow explicit quits (app.exit(0) sets code = Some(0)).
            if code.is_none() && close_to_tray && app_handle.webview_windows().is_empty() {
                api.prevent_exit();
                return;
            }
        }
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let RunEvent::Exit = event {
            // Ensure zero orphaned local backend processes on app exit
            let st = app_handle.state::<AppState>();
            st.local_backend.stop();
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        let _ = (app_handle, event);
    });
}
