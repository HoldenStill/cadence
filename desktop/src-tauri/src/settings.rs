use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DesktopSettings {
    /// When true, closing the main window destroys the WebView and keeps only the
    /// tiny Rust core (~5-10 MB) running in the system tray.
    pub close_to_tray: bool,
    pub quick_add_enabled: bool,
    pub quick_add_shortcut: String,
    pub notifications_enabled: bool,
    pub event_lead_minutes: u32,
    pub task_due_reminders: bool,
    pub notification_sound: bool,
    pub quiet_hours_start: Option<String>,
    pub quiet_hours_end: Option<String>,
    pub auto_check_updates: bool,
    pub auto_download_updates: bool,
    pub local_auto_start: bool,
    pub local_expose_caldav: bool,
    pub local_expose_mcp: bool,
    /// Seconds between background sync / outbox replay runs (0 = manual only).
    pub sync_interval_seconds: u32,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            quick_add_enabled: true,
            quick_add_shortcut: "CommandOrControl+Shift+Space".to_string(),
            notifications_enabled: true,
            event_lead_minutes: 15,
            task_due_reminders: true,
            notification_sound: true,
            quiet_hours_start: None,
            quiet_hours_end: None,
            auto_check_updates: true,
            auto_download_updates: false,
            local_auto_start: false,
            local_expose_caldav: false,
            local_expose_mcp: false,
            sync_interval_seconds: 45,
        }
    }
}

pub fn settings_path(app_data_dir: &PathBuf) -> PathBuf {
    app_data_dir.join("desktop_settings.json")
}

pub fn load_settings(app_data_dir: &PathBuf) -> DesktopSettings {
    let path = settings_path(app_data_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return DesktopSettings::default();
    };
    serde_json::from_str::<DesktopSettings>(&raw).unwrap_or_default()
}

pub fn save_settings(app_data_dir: &PathBuf, settings: &DesktopSettings) -> Result<(), String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    let path = settings_path(app_data_dir);
    let raw = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize desktop settings: {e}"))?;
    fs::write(&path, raw).map_err(|e| format!("Failed to write desktop settings: {e}"))
}
