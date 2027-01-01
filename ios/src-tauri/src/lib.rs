mod settings;

use cadence_core::db::{self, OutboxItem, ProfileDb, SyncLogEntry};
use cadence_core::profiles::{
    delete_profile_secrets, load_profiles, new_profile_id, normalize_base_url, profile_db_path,
    save_profiles, set_custom_headers, set_keyring_service, ProfileKind, ProfilesStore,
    ServerProfile,
};
use cadence_core::proxy::{
    forward_request, set_user_agent, test_connection, ConnectionTestResult, ProxyResponse,
};
use cadence_core::reminders::{plan_upcoming_reminders, ReminderConfig};
use cadence_core::sync::{
    export_bundle, import_bundle, replay_outbox, BundleStats, SyncStatusSnapshot,
};
use chrono::Utc;
use serde_json::Value;
use settings::{load_settings, save_settings, IosSettings};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_cadence_ios_native::{
    sync_notifications_from_rust, CadenceIosNativeExt, ScheduledNotificationItem,
};

pub struct IosAppState {
    pub app_data_dir: PathBuf,
    pub settings: Mutex<IosSettings>,
    pub profiles: Mutex<ProfilesStore>,
    pub active_db: Mutex<Option<Arc<ProfileDb>>>,
    pub sync_state: Mutex<SyncStatusSnapshot>,
    pub sync_notify: Arc<tokio::sync::Notify>,
}

impl IosAppState {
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

    pub fn reschedule_local_notifications(&self, app: &AppHandle) {
        let cfg = self.settings.lock().map(|s| s.clone()).unwrap_or_default();
        let Some(db) = self.open_active_db() else {
            sync_notifications_from_rust(app, Vec::new());
            return;
        };
        let reminder_cfg = ReminderConfig {
            notifications_enabled: cfg.notifications_enabled,
            event_lead_minutes: cfg.event_lead_minutes,
            task_due_reminders: cfg.task_due_reminders,
            quiet_hours_start: cfg.quiet_hours_start.clone(),
            quiet_hours_end: cfg.quiet_hours_end.clone(),
        };
        let planned = plan_upcoming_reminders(&db, &reminder_cfg, Utc::now(), 60);
        let items: Vec<ScheduledNotificationItem> = planned
            .into_iter()
            .map(|r| ScheduledNotificationItem {
                id: r.id.to_string(),
                title: r.title,
                body: r.body,
                fire_at_unix_ms: r.fire_at_unix_ms,
                sound: cfg.notification_sound,
            })
            .collect();
        sync_notifications_from_rust(app, items);

        if cfg.app_icon_badge {
            let open_tasks = db
                .list_tasks()
                .ok()
                .map(|tasks| {
                    tasks
                        .iter()
                        .filter(|t| !t.get("done").and_then(|v| v.as_bool()).unwrap_or(false))
                        .count() as i64
                })
                .unwrap_or(0);
            let _ = app.cadence_ios_native().set_app_badge(open_tasks);
        } else {
            let _ = app.cadence_ios_native().set_app_badge(0);
        }
    }
}

// --- Settings IPC ---
#[tauri::command]
fn get_ios_settings(state: State<IosAppState>) -> IosSettings {
    state.settings.lock().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
fn save_ios_settings(
    app: AppHandle,
    state: State<IosAppState>,
    updates: IosSettings,
) -> Result<IosSettings, String> {
    save_settings(&state.app_data_dir, &updates)?;
    if let Ok(mut s) = state.settings.lock() {
        *s = updates.clone();
    }
    state.reschedule_local_notifications(&app);
    state.sync_notify.notify_one();
    Ok(updates)
}

#[tauri::command]
fn reschedule_ios_notifications(app: AppHandle, state: State<IosAppState>) {
    state.reschedule_local_notifications(&app);
}

// --- Profiles IPC (remote servers only on iOS) ---
#[tauri::command]
fn list_profiles(state: State<IosAppState>) -> ProfilesStore {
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
    state: State<IosAppState>,
    id: Option<String>,
    name: String,
    url: String,
    allow_self_signed_tls: bool,
    custom_headers: Option<HashMap<String, String>>,
    activate: bool,
) -> Result<ProfilesStore, String> {
    let normalized = normalize_base_url(&url)?;
    let pid = id.unwrap_or_else(new_profile_id);
    let mut has_headers = false;
    if let Some(ref hdrs) = custom_headers {
        has_headers = !hdrs.is_empty();
        set_custom_headers(&pid, hdrs)?;
    }

    let store_snapshot = {
        let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
        if let Some(existing) = store.profiles.iter_mut().find(|p| p.id == pid) {
            existing.name = name;
            existing.kind = ProfileKind::Remote;
            existing.url = normalized;
            existing.allow_self_signed_tls = allow_self_signed_tls;
            if custom_headers.is_some() {
                existing.has_custom_headers = has_headers;
            }
        } else {
            store.profiles.push(ServerProfile {
                id: pid.clone(),
                name,
                kind: ProfileKind::Remote,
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
        state.emit_sync_status(&app);
        state.reschedule_local_notifications(&app);
        let _ = app.emit("profile:changed", &store_snapshot);
    }

    Ok(store_snapshot)
}

#[tauri::command]
fn switch_profile(
    app: AppHandle,
    state: State<IosAppState>,
    profile_id: String,
) -> Result<ProfilesStore, String> {
    let snapshot = {
        let mut store = state.profiles.lock().map_err(|_| "Profiles lock poisoned")?;
        if !store.profiles.iter().any(|p| p.id == profile_id) {
            return Err("Profile not found".to_string());
        }
        store.active_profile_id = Some(profile_id);
        save_profiles(&state.app_data_dir, &store)?;
        store.clone()
    };

    if let Ok(mut db_guard) = state.active_db.lock() {
        *db_guard = None;
    }
    let _ = state.open_active_db();
    state.emit_sync_status(&app);
    state.reschedule_local_notifications(&app);
    state.sync_notify.notify_one();
    let _ = app.emit("profile:changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
fn delete_profile(
    app: AppHandle,
    state: State<IosAppState>,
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
    state.reschedule_local_notifications(&app);
    let _ = app.emit("profile:changed", &snapshot);
    Ok(snapshot)
}

// --- HTTP Proxy IPC ---
#[tauri::command]
async fn proxy_request(
    app: AppHandle,
    state: State<'_, IosAppState>,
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
fn cache_get_kv(state: State<IosAppState>, key: String) -> Result<Option<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(None);
    };
    db.kv_get(&key)
}

#[tauri::command]
fn cache_set_kv(state: State<IosAppState>, key: String, value: Value) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.kv_set(&key, &value)
}

#[tauri::command]
fn cache_list_tasks(state: State<IosAppState>) -> Result<Vec<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_tasks()
}

#[tauri::command]
fn cache_replace_tasks(
    app: AppHandle,
    state: State<IosAppState>,
    tasks: Vec<Value>,
) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.replace_tasks_from_server(&tasks)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_upsert_task(
    app: AppHandle,
    state: State<IosAppState>,
    id: i64,
    task: Value,
    is_temp: bool,
) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_task(id, &task, is_temp)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_delete_task(app: AppHandle, state: State<IosAppState>, id: i64) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.delete_task(id)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_list_events(state: State<IosAppState>) -> Result<Vec<Value>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_events()
}

#[tauri::command]
fn cache_upsert_events_server(
    app: AppHandle,
    state: State<IosAppState>,
    events: Vec<Value>,
) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_events_from_server(&events)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_upsert_event(
    app: AppHandle,
    state: State<IosAppState>,
    event: Value,
    is_temp: bool,
) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.upsert_event(&event, is_temp)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_delete_event(app: AppHandle, state: State<IosAppState>, uid: String) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.delete_event_by_uid(&uid)?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
fn cache_clear(app: AppHandle, state: State<IosAppState>) -> Result<(), String> {
    let Some(db) = state.open_active_db() else {
        return Ok(());
    };
    db.clear_cache()?;
    state.reschedule_local_notifications(&app);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn outbox_enqueue(
    app: AppHandle,
    state: State<IosAppState>,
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
fn get_sync_status(state: State<IosAppState>) -> SyncStatusSnapshot {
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
fn list_outbox(state: State<IosAppState>) -> Result<Vec<OutboxItem>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_outbox()
}

#[tauri::command]
fn retry_outbox_item(app: AppHandle, state: State<IosAppState>, seq: i64) -> Result<(), String> {
    if let Some(db) = state.open_active_db() {
        db.retry_outbox_item(seq)?;
    }
    state.emit_sync_status(&app);
    state.sync_notify.notify_one();
    Ok(())
}

#[tauri::command]
fn discard_outbox_item(app: AppHandle, state: State<IosAppState>, seq: i64) -> Result<(), String> {
    if let Some(db) = state.open_active_db() {
        db.remove_outbox_item(seq)?;
    }
    state.emit_sync_status(&app);
    Ok(())
}

#[tauri::command]
fn list_sync_logs(state: State<IosAppState>) -> Result<Vec<SyncLogEntry>, String> {
    let Some(db) = state.open_active_db() else {
        return Ok(vec![]);
    };
    db.list_logs(100)
}

#[tauri::command]
fn trigger_sync(state: State<IosAppState>) {
    state.sync_notify.notify_one();
}

// --- Export / Import Bundle IPC ---
#[tauri::command]
fn export_profile_bundle(state: State<IosAppState>, output_path: String) -> Result<BundleStats, String> {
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
    state: State<'_, IosAppState>,
    input_path: String,
) -> Result<BundleStats, String> {
    let profile = state
        .active_profile()
        .ok_or_else(|| "No active profile".to_string())?;
    import_bundle(&profile, &PathBuf::from(input_path)).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    set_keyring_service("com.cadence.ios");
    set_user_agent(concat!("CadenceiOS/", env!("CARGO_PKG_VERSION")));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_cadence_ios_native::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve iOS app data dir");
            let _ = std::fs::create_dir_all(&app_data_dir);

            let loaded_settings = load_settings(&app_data_dir);
            let loaded_profiles = load_profiles(&app_data_dir);
            let sync_notify = Arc::new(tokio::sync::Notify::new());

            let state = IosAppState {
                app_data_dir,
                settings: Mutex::new(loaded_settings),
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
                sync_notify: sync_notify.clone(),
            };
            let _ = state.open_active_db();
            state.reschedule_local_notifications(app.handle());
            app.manage(state);

            // Foreground outbox replay loop (paused naturally by iOS when suspended)
            let sync_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let interval_secs = sync_handle
                        .state::<IosAppState>()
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
                    let st = sync_handle.state::<IosAppState>();
                    let (Some(profile), Some(db)) = (st.active_profile(), st.open_active_db())
                    else {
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
                        st.reschedule_local_notifications(&sync_handle);
                        let _ = sync_handle.emit("sync:replayed", outcome.synced_count);
                    }
                    if outcome.failed_count > 0 {
                        let _ = sync_handle.emit("sync:failed", outcome.failed_count);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_ios_settings,
            save_ios_settings,
            reschedule_ios_notifications,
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
        ])
        .build(tauri::generate_context!())
        .expect("error while building Cadence iOS");

    app.run(|_app_handle, _event| {});
}
