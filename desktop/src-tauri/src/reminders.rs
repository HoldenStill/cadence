use crate::db::ProfileDb;
use crate::settings::DesktopSettings;
use chrono::{DateTime, Local, NaiveTime, Utc};
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

fn is_in_quiet_hours(now_local: NaiveTime, start_opt: &Option<String>, end_opt: &Option<String>) -> bool {
    let (Some(start_s), Some(end_s)) = (start_opt.as_deref(), end_opt.as_deref()) else {
        return false;
    };
    let (Ok(start), Ok(end)) = (
        NaiveTime::parse_from_str(start_s, "%H:%M"),
        NaiveTime::parse_from_str(end_s, "%H:%M"),
    ) else {
        return false;
    };
    if start <= end {
        now_local >= start && now_local <= end
    } else {
        // Overnight window (e.g. 22:00 -> 07:00)
        now_local >= start || now_local <= end
    }
}

pub fn check_and_fire_reminders(app: &AppHandle, db: &ProfileDb, settings: &DesktopSettings) {
    if !settings.notifications_enabled {
        return;
    }
    let now_local = Local::now().time();
    if is_in_quiet_hours(now_local, &settings.quiet_hours_start, &settings.quiet_hours_end) {
        return;
    }

    let now_utc = Utc::now();
    let lead_secs = (settings.event_lead_minutes as i64) * 60;

    // Event reminders (read directly from local SQLite — works even when main window is destroyed!)
    if let Ok(events) = db.list_events() {
        for ev in events {
            let all_day = ev.get("all_day").and_then(|v| v.as_bool()).unwrap_or(false);
            if all_day {
                continue;
            }
            let Some(uid) = ev.get("uid").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(start_str) = ev.get("start").and_then(|v| v.as_str()) else {
                continue;
            };
            let Ok(start_dt) = DateTime::parse_from_rfc3339(start_str) else {
                continue;
            };
            let diff = (start_dt.with_timezone(&Utc) - now_utc).num_seconds();
            if diff >= 0 && diff <= lead_secs {
                let key = format!("ev:{uid}:{start_str}");
                if db.was_notified(&key) {
                    continue;
                }
                let title = ev
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Upcoming event");
                let mins = ((diff + 59) / 60).max(1);
                let _ = app
                    .notification()
                    .builder()
                    .title(title)
                    .body(format!("Starts in {mins} min"))
                    .show();
                db.mark_notified(&key);
            }
        }
    }

    // Due task reminders
    if settings.task_due_reminders {
        if let Ok(tasks) = db.list_tasks() {
            for task in tasks {
                if task.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
                    continue;
                }
                let Some(id) = task.get("id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let Some(due_str) = task.get("due_date").and_then(|v| v.as_str()) else {
                    continue;
                };
                if due_str.is_empty() || due_str.starts_with("0001-01-01") {
                    continue;
                }
                let Ok(due_dt) = DateTime::parse_from_rfc3339(due_str) else {
                    continue;
                };
                let diff = (due_dt.with_timezone(&Utc) - now_utc).num_seconds();
                if diff >= -60 && diff <= lead_secs {
                    let key = format!("task:{id}:{due_str}");
                    if db.was_notified(&key) {
                        continue;
                    }
                    let title = task
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Task due soon");
                    let body = if diff <= 0 {
                        "Due now".to_string()
                    } else {
                        format!("Due in {} min", ((diff + 59) / 60).max(1))
                    };
                    let _ = app.notification().builder().title(title).body(body).show();
                    db.mark_notified(&key);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_hours_handles_day_and_overnight() {
        let noon = NaiveTime::from_hms_opt(12, 0, 0).unwrap();
        let late = NaiveTime::from_hms_opt(23, 30, 0).unwrap();
        let early = NaiveTime::from_hms_opt(6, 0, 0).unwrap();

        assert!(is_in_quiet_hours(
            late,
            &Some("22:00".into()),
            &Some("07:00".into())
        ));
        assert!(is_in_quiet_hours(
            early,
            &Some("22:00".into()),
            &Some("07:00".into())
        ));
        assert!(!is_in_quiet_hours(
            noon,
            &Some("22:00".into()),
            &Some("07:00".into())
        ));
        assert!(is_in_quiet_hours(
            noon,
            &Some("11:00".into()),
            &Some("13:00".into())
        ));
    }
}
