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
    let lead_secs = (cfg.event_lead_minutes as i64) * 60;
    let mut due = Vec::new();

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
                    .unwrap_or("Upcoming event")
                    .to_string();
                let mins = ((diff + 59) / 60).max(1);
                due.push(DueReminder {
                    key,
                    title,
                    body: format!("Starts in {mins} min"),
                });
            }
        }
    }

    if cfg.task_due_reminders {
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
                        .unwrap_or("Task due soon")
                        .to_string();
                    let body = if diff <= 0 {
                        "Due now".to_string()
                    } else {
                        format!("Due in {} min", ((diff + 59) / 60).max(1))
                    };
                    due.push(DueReminder { key, title, body });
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

    let lead = Duration::minutes(cfg.event_lead_minutes as i64);
    let mut planned = Vec::new();

    if let Ok(events) = db.list_events() {
        for ev in events {
            if ev.get("all_day").and_then(|v| v.as_bool()).unwrap_or(false) {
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
            let fire_utc = start_dt.with_timezone(&Utc) - lead;
            if fire_utc <= now_utc {
                continue;
            }
            let fire_local_time = fire_utc.with_timezone(&Local).time();
            if is_in_quiet_hours(fire_local_time, &cfg.quiet_hours_start, &cfg.quiet_hours_end) {
                continue;
            }
            let key = format!("ev:{uid}:{start_str}");
            let title = ev
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Upcoming event")
                .to_string();
            let body = if cfg.event_lead_minutes == 0 {
                "Starting now".to_string()
            } else {
                format!("Starts in {} min", cfg.event_lead_minutes)
            };
            planned.push(PlannedReminder {
                id: stable_notification_id(&key),
                key,
                title,
                body,
                fire_at_unix_ms: fire_utc.timestamp_millis(),
                fire_at_rfc3339: fire_utc.to_rfc3339(),
            });
        }
    }

    if cfg.task_due_reminders {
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
                let fire_utc = due_dt.with_timezone(&Utc) - lead;
                if fire_utc <= now_utc {
                    continue;
                }
                let fire_local_time = fire_utc.with_timezone(&Local).time();
                if is_in_quiet_hours(fire_local_time, &cfg.quiet_hours_start, &cfg.quiet_hours_end) {
                    continue;
                }
                let key = format!("task:{id}:{due_str}");
                let title = task
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Task due soon")
                    .to_string();
                let body = if cfg.event_lead_minutes == 0 {
                    "Due now".to_string()
                } else {
                    format!("Due in {} min", cfg.event_lead_minutes)
                };
                planned.push(PlannedReminder {
                    id: stable_notification_id(&key),
                    key,
                    title,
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
}
