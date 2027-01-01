use crate::db::ProfileDb;
use chrono::{DateTime, Duration, Local, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

#[derive(Debug, Clone)]
pub struct ReminderConfig {
    pub notifications_enabled: bool,
    pub event_lead_minutes: u32,
    pub task_due_reminders: bool,
    pub quiet_hours_start: Option<String>,
    pub quiet_hours_end: Option<String>,
}

/// Immediate reminder emitted by the desktop polling loop.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DueReminder {
    pub key: String,
    pub title: String,
    pub body: String,
}

/// Future reminder pre-scheduled with iOS UNUserNotificationCenter (<= 64 pending slots).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedReminder {
    pub id: i32,
    pub key: String,
    pub title: String,
    pub body: String,
    pub fire_at_unix_ms: i64,
    pub fire_at_rfc3339: String,
}

pub fn is_in_quiet_hours(
    local_time: NaiveTime,
    start_opt: &Option<String>,
    end_opt: &Option<String>,
) -> bool {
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
        local_time >= start && local_time <= end
    } else {
        // Overnight window (e.g. 22:00 -> 07:00)
        local_time >= start || local_time <= end
    }
}

fn stable_notification_id(key: &str) -> i32 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    // Keep strictly positive 31-bit integer so iOS/Tauri IDs stay predictable
    ((hasher.finish() & 0x7fff_fffe) as i32).max(1)
}

fn format_lead_body(prefix: &str, now_label: &str, mins: i64) -> String {
    if mins <= 0 {
        return now_label.to_string();
    }
    if mins % 1440 == 0 {
        let days = mins / 1440;
        return format!("{prefix} in {days} day{}", if days == 1 { "" } else { "s" });
    }
    if mins % 60 == 0 {
        let hrs = mins / 60;
        return format!("{prefix} in {hrs} hr");
    }
    format!("{prefix} in {mins} min")
}

/// Resolve all trigger times for an event: explicit VALARM `reminder_minutes` if non-empty,
/// otherwise falling back to global `default_lead_minutes`.
fn event_reminder_triggers(
    ev: &serde_json::Value,
    default_lead_minutes: u32,
) -> Vec<(String, DateTime<Utc>, String)> {
    if ev.get("all_day").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Vec::new();
    }
    let Some(uid) = ev.get("uid").and_then(|v| v.as_str()) else {
        return Vec::new();
    };
    let Some(start_str) = ev.get("start").and_then(|v| v.as_str()) else {
        return Vec::new();
    };
    let Ok(start_dt) = DateTime::parse_from_rfc3339(start_str) else {
        return Vec::new();
    };
    let start_utc = start_dt.with_timezone(&Utc);

    let explicit: Vec<i64> = ev
        .get("reminder_minutes")
        .and_then(|v| v.as_array())
        .map(|arr| {
            let mut vals: Vec<i64> = arr
                .iter()
                .filter_map(|x| x.as_i64())
                .filter(|m| *m >= 0)
                .collect();
            vals.sort_unstable();
            vals.dedup();
            vals
        })
        .unwrap_or_default();

    if !explicit.is_empty() {
        return explicit
            .into_iter()
            .map(|m| {
                (
                    format!("ev:{uid}:{start_str}:m{m}"),
                    start_utc - Duration::minutes(m),
                    format_lead_body("Starts", "Starting now", m),
                )
            })
            .collect();
    }

    let lead = default_lead_minutes as i64;
    vec![(
        format!("ev:{uid}:{start_str}"),
        start_utc - Duration::minutes(lead),
        format_lead_body("Starts", "Starting now", lead),
    )]
}

/// Resolve all trigger times for a task: explicit Vikunja `reminders` if non-empty,
/// otherwise falling back to `due_date - default_lead_minutes` when `task_due_reminders` is on.
fn task_reminder_triggers(
    task: &serde_json::Value,
    default_lead_minutes: u32,
    task_due_reminders: bool,
) -> Vec<(String, DateTime<Utc>, String)> {
    if task.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Vec::new();
    }
    let Some(id) = task.get("id").and_then(|v| v.as_i64()) else {
        return Vec::new();
    };
    let due_utc = task
        .get("due_date")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty() && !s.starts_with("0001-01-01"))
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc));

    let explicit_arr = task.get("reminders").and_then(|v| v.as_array());
    if let Some(arr) = explicit_arr {
        let mut triggers = Vec::new();
        for rem in arr {
            let abs_dt = rem
                .get("reminder")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty() && !s.starts_with("0001-01-01"))
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            let fire_utc = abs_dt.or_else(|| {
                let rel_to = rem.get("relative_to").and_then(|v| v.as_str()).unwrap_or("");
                let rel_period = rem.get("relative_period").and_then(|v| v.as_i64()).unwrap_or(0);
                if rel_to == "due_date" {
                    due_utc.map(|d| d + Duration::seconds(rel_period))
                } else {
                    None
                }
            });

            if let Some(fire) = fire_utc {
                let body = match due_utc {
                    Some(d) => {
                        let mins = (d - fire).num_seconds() / 60;
                        if mins >= 0 {
                            format_lead_body("Due", "Due now", mins)
                        } else {
                            "Reminder for task".to_string()
                        }
                    }
                    None => "Reminder for task".to_string(),
                };
                triggers.push((format!("task:{id}:rem:{}", fire.to_rfc3339()), fire, body));
            }
        }
        if !triggers.is_empty() {
            return triggers;
        }
    }

    if task_due_reminders {
        if let Some(d) = due_utc {
            let due_str = task.get("due_date").and_then(|v| v.as_str()).unwrap_or("");
            let lead = default_lead_minutes as i64;
            return vec![(
                format!("task:{id}:{due_str}"),
                d - Duration::minutes(lead),
                format_lead_body("Due", "Due now", lead),
            )];
        }
    }

    Vec::new()
}

/// Collect reminders that are due right now (used by desktop tray polling loop).
pub fn collect_due_reminders(db: &ProfileDb, cfg: &ReminderConfig) -> Vec<DueReminder> {
    if !cfg.notifications_enabled {
        return Vec::new();
    }
    let now_local = Local::now().time();
    if is_in_quiet_hours(now_local, &cfg.quiet_hours_start, &cfg.quiet_hours_end) {
        return Vec::new();
    }

    let now_utc = Utc::now();
    let mut due = Vec::new();

    if let Ok(events) = db.list_events() {
        for ev in events {
            let title = ev
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Upcoming event")
                .to_string();
            for (key, fire_utc, body) in event_reminder_triggers(&ev, cfg.event_lead_minutes) {
                let elapsed = (now_utc - fire_utc).num_seconds();
                // Trigger once fire time arrives (within a 15-minute catch-up window)
                if (0..=900).contains(&elapsed) && !db.was_notified(&key) {
                    due.push(DueReminder {
                        key,
                        title: title.clone(),
                        body,
                    });
                }
            }
        }
    }

    if let Ok(tasks) = db.list_tasks() {
        for task in tasks {
            let title = task
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Task reminder")
                .to_string();
            for (key, fire_utc, body) in
                task_reminder_triggers(&task, cfg.event_lead_minutes, cfg.task_due_reminders)
            {
                let elapsed = (now_utc - fire_utc).num_seconds();
                if (0..=900).contains(&elapsed) && !db.was_notified(&key) {
                    due.push(DueReminder {
                        key,
                        title: title.clone(),
                        body,
                    });
                }
            }
        }
    }

    due
}

/// Build the soonest future reminders to pre-schedule natively (e.g. iOS UNUserNotificationCenter).
/// Respects quiet hours at fire time and caps output at `max_count` (iOS enforces 64 pending total).
pub fn plan_upcoming_reminders(
    db: &ProfileDb,
    cfg: &ReminderConfig,
    now_utc: DateTime<Utc>,
    max_count: usize,
) -> Vec<PlannedReminder> {
    if !cfg.notifications_enabled || max_count == 0 {
        return Vec::new();
    }

    let mut planned = Vec::new();

    if let Ok(events) = db.list_events() {
        for ev in events {
            let title = ev
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Upcoming event")
                .to_string();
            for (key, fire_utc, body) in event_reminder_triggers(&ev, cfg.event_lead_minutes) {
                if fire_utc <= now_utc {
                    continue;
                }
                let fire_local_time = fire_utc.with_timezone(&Local).time();
                if is_in_quiet_hours(fire_local_time, &cfg.quiet_hours_start, &cfg.quiet_hours_end) {
                    continue;
                }
                planned.push(PlannedReminder {
                    id: stable_notification_id(&key),
                    key,
                    title: title.clone(),
                    body,
                    fire_at_unix_ms: fire_utc.timestamp_millis(),
                    fire_at_rfc3339: fire_utc.to_rfc3339(),
                });
            }
        }
    }

    if let Ok(tasks) = db.list_tasks() {
        for task in tasks {
            let title = task
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Task due soon")
                .to_string();
            for (key, fire_utc, body) in
                task_reminder_triggers(&task, cfg.event_lead_minutes, cfg.task_due_reminders)
            {
                if fire_utc <= now_utc {
                    continue;
                }
                let fire_local_time = fire_utc.with_timezone(&Local).time();
                if is_in_quiet_hours(fire_local_time, &cfg.quiet_hours_start, &cfg.quiet_hours_end) {
                    continue;
                }
                planned.push(PlannedReminder {
                    id: stable_notification_id(&key),
                    key,
                    title: title.clone(),
                    body,
                    fire_at_unix_ms: fire_utc.timestamp_millis(),
                    fire_at_rfc3339: fire_utc.to_rfc3339(),
                });
            }
        }
    }

    planned.sort_by_key(|r| r.fire_at_unix_ms);
    planned.truncate(max_count);
    planned
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn quiet_hours_handles_day_and_overnight() {
        let noon = NaiveTime::from_hms_opt(12, 0, 0).unwrap();
        let late = NaiveTime::from_hms_opt(23, 30, 0).unwrap();
        let early = NaiveTime::from_hms_opt(6, 0, 0).unwrap();

        assert!(is_in_quiet_hours(late, &Some("22:00".into()), &Some("07:00".into())));
        assert!(is_in_quiet_hours(early, &Some("22:00".into()), &Some("07:00".into())));
        assert!(!is_in_quiet_hours(noon, &Some("22:00".into()), &Some("07:00".into())));
        assert!(is_in_quiet_hours(noon, &Some("11:00".into()), &Some("13:00".into())));
    }

    #[test]
    fn plans_sorted_capped_future_reminders() {
        let db = ProfileDb::open_in_memory().unwrap();
        let now = Utc::now();
        for i in 1..=5 {
            let start = (now + Duration::hours(i * 2)).to_rfc3339();
            db.upsert_event(
                &json!({ "uid": format!("ev-{i}"), "title": format!("Event {i}"), "start": start, "all_day": false }),
                false,
            )
            .unwrap();
        }
        // Past event should be skipped
        db.upsert_event(
            &json!({ "uid": "past", "title": "Old", "start": (now - Duration::hours(1)).to_rfc3339(), "all_day": false }),
            false,
        )
        .unwrap();
        // Completed task should be skipped
        db.upsert_task(
            1,
            &json!({ "id": 1, "title": "Done", "done": true, "due_date": (now + Duration::hours(1)).to_rfc3339() }),
            false,
        )
        .unwrap();
        // Open task sooner than events
        db.upsert_task(
            2,
            &json!({ "id": 2, "title": "Soon task", "done": false, "due_date": (now + Duration::minutes(45)).to_rfc3339() }),
            false,
        )
        .unwrap();

        let cfg = ReminderConfig {
            notifications_enabled: true,
            event_lead_minutes: 15,
            task_due_reminders: true,
            quiet_hours_start: None,
            quiet_hours_end: None,
        };
        let planned = plan_upcoming_reminders(&db, &cfg, now, 3);
        assert_eq!(planned.len(), 3);
        assert_eq!(planned[0].title, "Soon task");
        assert_eq!(planned[1].title, "Event 1");
        assert_eq!(planned[2].title, "Event 2");
        assert!(planned.iter().all(|r| r.id > 0));
    }

    #[test]
    fn honors_per_event_valarms_and_per_task_reminders() {
        let db = ProfileDb::open_in_memory().unwrap();
        let now = Utc::now();
        let ev_start = (now + Duration::hours(3)).to_rfc3339();
        db.upsert_event(
            &json!({
                "uid": "ev-valarm",
                "title": "Drum lesson",
                "start": ev_start,
                "all_day": false,
                "reminder_minutes": [60, 10]
            }),
            false,
        )
        .unwrap();

        let due_date = (now + Duration::hours(4)).to_rfc3339();
        let abs_rem = (now + Duration::minutes(30)).to_rfc3339();
        db.upsert_task(
            10,
            &json!({
                "id": 10,
                "title": "Set up drumkit",
                "done": false,
                "due_date": due_date,
                "reminders": [
                    { "reminder": abs_rem, "relative_period": 0, "relative_to": null },
                    { "relative_period": -3600, "relative_to": "due_date" }
                ]
            }),
            false,
        )
        .unwrap();

        let cfg = ReminderConfig {
            notifications_enabled: true,
            event_lead_minutes: 15,
            task_due_reminders: true,
            quiet_hours_start: None,
            quiet_hours_end: None,
        };
        let planned = plan_upcoming_reminders(&db, &cfg, now, 10);
        // 2 explicit task reminders + 2 explicit event VALARMs (no duplicate 15m default)
        assert_eq!(planned.len(), 4);
        assert_eq!(planned[0].title, "Set up drumkit");
        assert_eq!(planned[1].body, "Starts in 1 hr");
        assert_eq!(planned[2].body, "Starts in 10 min");
        assert_eq!(planned[3].body, "Due in 1 hr");
    }
}
