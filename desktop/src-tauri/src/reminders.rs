use crate::settings::DesktopSettings;
use cadence_core::db::ProfileDb;
use cadence_core::reminders::{collect_due_reminders, ReminderConfig};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

pub fn check_and_fire_reminders(app: &AppHandle, db: &ProfileDb, settings: &DesktopSettings) {
    let cfg = ReminderConfig {
        notifications_enabled: settings.notifications_enabled,
        event_lead_minutes: settings.event_lead_minutes,
        task_due_reminders: settings.task_due_reminders,
        quiet_hours_start: settings.quiet_hours_start.clone(),
        quiet_hours_end: settings.quiet_hours_end.clone(),
    };

    for reminder in collect_due_reminders(db, &cfg) {
        if app
            .notification()
            .builder()
            .title(&reminder.title)
            .body(&reminder.body)
            .show()
            .is_ok()
        {
            db.mark_notified(&reminder.key);
        }
    }
}
