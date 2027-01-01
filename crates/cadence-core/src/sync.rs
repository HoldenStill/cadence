use crate::db::ProfileDb;
use crate::profiles::ServerProfile;
use crate::proxy::forward_request;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncStatusSnapshot {
    pub online: bool,
    pub syncing: bool,
    pub pending: i64,
    pub failed: i64,
    pub auth_required: bool,
    pub last_synced_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleStats {
    pub calendars: usize,
    pub events: usize,
    pub projects: usize,
    pub labels: usize,
    pub tasks: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CadenceBundle {
    version: u32,
    exported_at: String,
    source_profile_name: String,
    settings: Value,
    calendars: Vec<Value>,
    projects: Vec<Value>,
    labels: Vec<Value>,
    tasks: Vec<Value>,
    events: Vec<Value>,
}

/// Replace any temporary IDs appearing in a URL path segment or query string.
/// Keys are processed longest-first on segment boundaries so `-1` never corrupts `-10`.
pub fn resolve_path_temp_ids(path: &str, temp_map: &HashMap<String, String>) -> String {
    let mut keys: Vec<&String> = temp_map.keys().collect();
    keys.sort_by(|a, b| b.len().cmp(&a.len()));
    let is_delim = |c: char| matches!(c, '/' | '?' | '&' | '=');
    let mut out = path.to_string();
    for temp_id in keys {
        if temp_id.is_empty() || !out.contains(temp_id.as_str()) {
            continue;
        }
        let real_id = &temp_map[temp_id];
        let mut rebuilt = String::with_capacity(out.len());
        let mut idx = 0;
        while let Some(rel) = out[idx..].find(temp_id.as_str()) {
            let abs = idx + rel;
            let end = abs + temp_id.len();
            let before_ok = abs == 0 || out[..abs].chars().next_back().is_some_and(is_delim);
            let after_ok = end == out.len() || out[end..].chars().next().is_some_and(is_delim);
            rebuilt.push_str(&out[idx..abs]);
            if before_ok && after_ok {
                rebuilt.push_str(real_id);
            } else {
                rebuilt.push_str(temp_id);
            }
            idx = end;
        }
        rebuilt.push_str(&out[idx..]);
        out = rebuilt;
    }
    out
}

/// Recursively rewrite temporary IDs in JSON payloads (supports both exact string
/// matches like "offline-..." and negative integer IDs like -1001).
pub fn resolve_json_temp_ids(value: &Value, temp_map: &HashMap<String, String>) -> Value {
    match value {
        Value::String(s) => {
            if let Some(real) = temp_map.get(s) {
                Value::String(real.clone())
            } else {
                Value::String(s.clone())
            }
        }
        Value::Number(n) => {
            let key = n.to_string();
            if let Some(real) = temp_map.get(&key) {
                if let Ok(parsed_i64) = real.parse::<i64>() {
                    return Value::Number(parsed_i64.into());
                }
                return Value::String(real.clone());
            }
            Value::Number(n.clone())
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|i| resolve_json_temp_ids(i, temp_map))
                .collect(),
        ),
        Value::Object(map) => {
            let mut next = Map::new();
            for (k, v) in map {
                next.insert(k.clone(), resolve_json_temp_ids(v, temp_map));
            }
            Value::Object(next)
        }
        other => other.clone(),
    }
}

pub struct ReplayOutcome {
    pub online: bool,
    pub auth_required: bool,
    pub synced_count: usize,
    pub failed_count: usize,
}

/// Replay queued outbox operations strictly in FIFO order (last-write-wins).
/// Non-network HTTP errors (404/409/422/5xx) mark just that item failed so
/// subsequent unrelated operations continue syncing cleanly.
pub async fn replay_outbox(profile: &ServerProfile, db: &ProfileDb) -> ReplayOutcome {
    let mut synced_count = 0usize;
    let mut failed_count = 0usize;
    let mut temp_map = db.get_temp_id_map().unwrap_or_default();

    loop {
        let next_item = match db.next_pending_outbox() {
            Ok(Some(item)) => item,
            _ => break,
        };

        let resolved_path = resolve_path_temp_ids(&next_item.path, &temp_map);
        let resolved_body = next_item
            .body
            .as_ref()
            .map(|b| resolve_json_temp_ids(b, &temp_map));

        let resp = forward_request(profile, &next_item.method, &resolved_path, resolved_body).await;

        if resp.offline {
            let _ = db.append_log(
                "info",
                &next_item.op_type,
                "Server unreachable; paused offline queue replay",
            );
            return ReplayOutcome {
                online: false,
                auth_required: false,
                synced_count,
                failed_count,
            };
        }

        if resp.unauthorized {
            let _ = db.append_log(
                "warn",
                &next_item.op_type,
                "Authentication required; sign in to resume syncing",
            );
            return ReplayOutcome {
                online: true,
                auth_required: true,
                synced_count,
                failed_count,
            };
        }

        if resp.ok {
            if let (Some(temp_id), Some(entity_type)) = (
                next_item.entity_temp_id.as_deref(),
                next_item.entity_type.as_deref(),
            ) {
                let real_id_opt = match entity_type {
                    "task" | "project" | "label" | "bucket" | "share" => resp
                        .body
                        .get("id")
                        .and_then(|v| v.as_i64())
                        .map(|n| n.to_string()),
                    "event" => resp
                        .body
                        .get("uid")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    "calendar" => resp
                        .body
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    "schedule_task" => resp
                        .body
                        .get("event")
                        .and_then(|e| e.get("uid"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    _ => None,
                };

                if let Some(real_id) = real_id_opt {
                    let _ = db.record_temp_id(temp_id, &real_id, entity_type);
                    temp_map.insert(temp_id.to_string(), real_id.clone());
                    if entity_type == "task" {
                        if let (Ok(tid), Ok(rid)) = (temp_id.parse::<i64>(), real_id.parse::<i64>())
                        {
                            let _ = db.delete_task(tid);
                            let _ = db.upsert_task(rid, &resp.body, false);
                        }
                    } else if entity_type == "event" {
                        let _ = db.replace_temp_event_uid(temp_id, &resp.body);
                    } else if entity_type == "schedule_task" {
                        if let Some(ev) = resp.body.get("event") {
                            let _ = db.replace_temp_event_uid(temp_id, ev);
                        }
                        if let Some(task) = resp.body.get("task") {
                            if let Some(rid) = task.get("id").and_then(|v| v.as_i64()) {
                                let _ = db.upsert_task(rid, task, false);
                            }
                        }
                    }
                }
            }
            let _ = db.remove_outbox_item(next_item.seq);
            synced_count += 1;
        } else {
            let err_msg = resp
                .error
                .unwrap_or_else(|| format!("HTTP {} during replay", resp.status));
            let _ = db.mark_outbox_failed(next_item.seq, &err_msg);
            let _ = db.append_log("warn", &next_item.op_type, &err_msg);
            failed_count += 1;
        }
    }

    ReplayOutcome {
        online: true,
        auth_required: false,
        synced_count,
        failed_count,
    }
}

/// Export active profile cache into a portable `.cadence-bundle.zip`.
pub fn export_bundle(
    source_profile_name: &str,
    db: &ProfileDb,
    output_path: &Path,
) -> Result<BundleStats, String> {
    let settings = db.kv_get("settings")?.unwrap_or_else(|| json!({}));
    let calendars = db
        .kv_get("calendars")?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let projects = db
        .kv_get("projects")?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let labels = db
        .kv_get("labels")?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let tasks = db.list_tasks()?;
    let events = db.list_events()?;

    let stats = BundleStats {
        calendars: calendars.len(),
        events: events.len(),
        projects: projects.len(),
        labels: labels.len(),
        tasks: tasks.len(),
    };

    let bundle = CadenceBundle {
        version: 1,
        exported_at: Utc::now().to_rfc3339(),
        source_profile_name: source_profile_name.to_string(),
        settings,
        calendars,
        projects,
        labels,
        tasks,
        events,
    };

    let file = File::create(output_path).map_err(|e| format!("Failed to create bundle: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file("bundle.json", options)
        .map_err(|e| e.to_string())?;
    let raw = serde_json::to_vec_pretty(&bundle).map_err(|e| e.to_string())?;
    zip.write_all(&raw).map_err(|e| e.to_string())?;
    zip.finish().map_err(|e| e.to_string())?;

    Ok(stats)
}

/// One-way import of a `.cadence-bundle.zip` into the active profile via its API.
/// Remaps calendar/project/label/task IDs safely without overwriting existing server items.
pub async fn import_bundle(
    profile: &ServerProfile,
    input_path: &Path,
) -> Result<BundleStats, String> {
    let file = File::open(input_path).map_err(|e| format!("Failed to open bundle: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid bundle archive: {e}"))?;
    let mut entry = archive
        .by_name("bundle.json")
        .map_err(|_| "Bundle archive missing bundle.json".to_string())?;
    let mut raw = String::new();
    entry.read_to_string(&mut raw).map_err(|e| e.to_string())?;
    let bundle: CadenceBundle =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid bundle JSON: {e}"))?;

    let mut cal_map: HashMap<String, String> = HashMap::new();
    let mut proj_map: HashMap<i64, i64> = HashMap::new();
    let mut label_map: HashMap<i64, i64> = HashMap::new();
    let mut task_map: HashMap<i64, i64> = HashMap::new();
    let mut stats = BundleStats {
        calendars: 0,
        events: 0,
        projects: 0,
        labels: 0,
        tasks: 0,
    };

    for cal in &bundle.calendars {
        let old_id = cal.get("id").and_then(|v| v.as_str()).unwrap_or_default();
        let name = cal.get("name").and_then(|v| v.as_str()).unwrap_or("Imported");
        let color = cal
            .get("color_hex")
            .and_then(|v| v.as_str())
            .unwrap_or("#5B8DEF");
        let resp = forward_request(
            profile,
            "POST",
            "/api/calendars",
            Some(json!({ "name": name, "color_hex": color })),
        )
        .await;
        if resp.ok {
            if let Some(new_id) = resp.body.get("id").and_then(|v| v.as_str()) {
                cal_map.insert(old_id.to_string(), new_id.to_string());
                stats.calendars += 1;
            }
        }
    }

    for proj in &bundle.projects {
        let old_id = proj.get("id").and_then(|v| v.as_i64()).unwrap_or_default();
        let title = proj.get("title").and_then(|v| v.as_str()).unwrap_or("Imported");
        let resp = forward_request(
            profile,
            "POST",
            "/api/projects",
            Some(json!({
                "title": title,
                "hex_color": proj.get("hex_color"),
                "description": proj.get("description"),
            })),
        )
        .await;
        if resp.ok {
            if let Some(new_id) = resp.body.get("id").and_then(|v| v.as_i64()) {
                proj_map.insert(old_id, new_id);
                stats.projects += 1;
            }
        }
    }

    for lbl in &bundle.labels {
        let old_id = lbl.get("id").and_then(|v| v.as_i64()).unwrap_or_default();
        let title = lbl.get("title").and_then(|v| v.as_str()).unwrap_or("label");
        let hex_color = lbl
            .get("hex_color")
            .and_then(|v| v.as_str())
            .unwrap_or("#5B8DEF");
        let resp = forward_request(
            profile,
            "POST",
            "/api/labels",
            Some(json!({ "title": title, "hex_color": hex_color })),
        )
        .await;
        if resp.ok {
            if let Some(new_id) = resp.body.get("id").and_then(|v| v.as_i64()) {
                label_map.insert(old_id, new_id);
                stats.labels += 1;
            }
        }
    }

    let mut top_tasks: Vec<&Value> = Vec::new();
    let mut sub_tasks: Vec<&Value> = Vec::new();
    for t in &bundle.tasks {
        if t.get("parent_task_id").and_then(|v| v.as_i64()).is_some() {
            sub_tasks.push(t);
        } else {
            top_tasks.push(t);
        }
    }
    for t in top_tasks {
        let old_id = t.get("id").and_then(|v| v.as_i64()).unwrap_or_default();
        let old_proj = t.get("project_id").and_then(|v| v.as_i64()).unwrap_or_default();
        let mapped_proj = proj_map.get(&old_proj).copied();
        let mapped_labels: Vec<i64> = t
            .get("label_items")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|l| l.get("id").and_then(|v| v.as_i64()))
                    .filter_map(|lid| label_map.get(&lid).copied())
                    .collect()
            })
            .unwrap_or_default();
        let resp = forward_request(
            profile,
            "POST",
            "/api/tasks",
            Some(json!({
                "title": t.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled"),
                "project_id": mapped_proj,
                "description": t.get("description"),
                "due_date": t.get("due_date"),
                "hex_color": t.get("hex_color"),
                "priority": t.get("priority"),
                "is_favorite": t.get("is_favorite").and_then(|v| v.as_bool()).unwrap_or(false),
                "estimate_minutes": t.get("estimate_minutes"),
                "label_ids": mapped_labels,
            })),
        )
        .await;
        if resp.ok {
            if let Some(new_id) = resp.body.get("id").and_then(|v| v.as_i64()) {
                task_map.insert(old_id, new_id);
                stats.tasks += 1;
                if t.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
                    let _ = forward_request(
                        profile,
                        "POST",
                        &format!("/api/tasks/{new_id}/complete?done=true"),
                        None,
                    )
                    .await;
                }
            }
        }
    }

    for st in sub_tasks {
        let Some(old_parent) = st.get("parent_task_id").and_then(|v| v.as_i64()) else {
            continue;
        };
        let Some(&new_parent) = task_map.get(&old_parent) else {
            continue;
        };
        let title = st.get("title").and_then(|v| v.as_str()).unwrap_or("Subtask");
        let resp = forward_request(
            profile,
            "POST",
            &format!("/api/tasks/{new_parent}/subtasks"),
            Some(json!({ "title": title })),
        )
        .await;
        if resp.ok {
            stats.tasks += 1;
        }
    }

    let mut seen_uids = std::collections::HashSet::new();
    for ev in &bundle.events {
        let uid = ev.get("uid").and_then(|v| v.as_str()).unwrap_or_default();
        if !uid.is_empty() && !seen_uids.insert(uid.to_string()) {
            continue;
        }
        let old_cal = ev.get("calendar_id").and_then(|v| v.as_str()).unwrap_or_default();
        let target_cal = cal_map.get(old_cal).map(|s| s.as_str());
        let resp = forward_request(
            profile,
            "POST",
            "/api/events",
            Some(json!({
                "title": ev.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled"),
                "start_datetime": ev.get("start"),
                "end_datetime": ev.get("end"),
                "calendar_id": target_cal,
                "all_day": ev.get("all_day").and_then(|v| v.as_bool()).unwrap_or(false),
                "rrule": ev.get("rrule"),
                "timezone": ev.get("timezone"),
                "color_hex": ev.get("color_hex"),
                "description": ev.get("description"),
                "location": ev.get("location"),
            })),
        )
        .await;
        if resp.ok {
            stats.events += 1;
        }
    }

    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_temp_ids_in_paths_and_json() {
        let mut map = HashMap::new();
        map.insert("-1001".to_string(), "42".to_string());
        map.insert("offline-abc".to_string(), "real-uid-9".to_string());

        assert_eq!(resolve_path_temp_ids("/api/tasks/-1001/subtasks", &map), "/api/tasks/42/subtasks");
        assert_eq!(resolve_path_temp_ids("/api/events/offline-abc", &map), "/api/events/real-uid-9");

        let payload = json!({
            "task_id": -1001,
            "event_uid": "offline-abc",
            "nested": [-1001, "keep-me"]
        });
        let resolved = resolve_json_temp_ids(&payload, &map);
        assert_eq!(resolved["task_id"], 42);
        assert_eq!(resolved["event_uid"], "real-uid-9");
        assert_eq!(resolved["nested"][0], 42);
        assert_eq!(resolved["nested"][1], "keep-me");
    }

    #[test]
    fn exports_bundle_zip() {
        let db = ProfileDb::open_in_memory().unwrap();
        db.upsert_task(1, &json!({"id": 1, "title": "T1"}), false).unwrap();
        let tmp = std::env::temp_dir().join("cadence_test_bundle.zip");
        let stats = export_bundle("Test", &db, &tmp).unwrap();
        assert_eq!(stats.tasks, 1);
        assert!(tmp.exists());
        let _ = std::fs::remove_file(&tmp);
    }
}
