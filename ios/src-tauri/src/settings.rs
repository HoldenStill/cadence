use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct IosSettings {
    pub notifications_enabled: bool,
    pub event_lead_minutes: u32,
    pub task_due_reminders: bool,
    pub notification_sound: bool,
    pub app_icon_badge: bool,
    pub haptics_enabled: bool,
    pub quiet_hours_start: Option<String>,
    pub quiet_hours_end: Option<String>,
    /// Seconds between foreground background-sync/outbox replay attempts (0 = manual only).
    pub sync_interval_seconds: u32,
}

impl Default for IosSettings {
    fn default() -> Self {
        Self {
            notifications_enabled: true,
            event_lead_minutes: 15,
            task_due_reminders: true,
            notification_sound: true,
            app_icon_badge: true,
            haptics_enabled: true,
            quiet_hours_start: None,
            quiet_hours_end: None,
            sync_interval_seconds: 45,
        }
    }
}

pub fn settings_path(app_data_dir: &Path) -> std::path::PathBuf {
    app_data_dir.join("ios_settings.json")
}

pub fn load_settings(app_data_dir: &Path) -> IosSettings {
    let path = settings_path(app_data_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return IosSettings::default();
    };
    serde_json::from_str::<IosSettings>(&raw).unwrap_or_default()
}

pub fn save_settings(app_data_dir: &Path, settings: &IosSettings) -> Result<(), String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    let path = settings_path(app_data_dir);
    let raw = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize iOS settings: {e}"))?;
    fs::write(&path, raw).map_err(|e| format!("Failed to write iOS settings: {e}"))
}
