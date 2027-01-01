use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxItem {
    pub seq: i64,
    pub op_id: String,
    pub method: String,
    pub path: String,
    pub body: Option<Value>,
    pub op_type: String,
    pub entity_temp_id: Option<String>,
    pub entity_type: Option<String>,
    pub status: String,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncLogEntry {
    pub id: i64,
    pub level: String,
    pub op_type: String,
    pub message: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncCounts {
    pub pending: i64,
    pub failed: i64,
}

pub struct ProfileDb {
    conn: Mutex<Connection>,
}

impl ProfileDb {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create db dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("Failed to open SQLite db: {e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 4000;",
        )
        .map_err(|e| format!("Failed to configure SQLite PRAGMAs: {e}"))?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS cache_kv (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cached_tasks (
                id INTEGER PRIMARY KEY,
                data_json TEXT NOT NULL,
                is_temp INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cached_events (
                uid TEXT PRIMARY KEY,
                calendar_id TEXT NOT NULL DEFAULT '',
                data_json TEXT NOT NULL,
                is_temp INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS outbox (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                op_id TEXT UNIQUE NOT NULL,
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                body_json TEXT,
                op_type TEXT NOT NULL,
                entity_temp_id TEXT,
                entity_type TEXT,
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'syncing', 'failed')),
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS temp_id_map (
                temp_id TEXT PRIMARY KEY,
                real_id TEXT NOT NULL,
                entity_type TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                level TEXT NOT NULL,
                op_type TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS notified_keys (
                key TEXT PRIMARY KEY,
                notified_at TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))
    }

    fn now_iso() -> String {
        Utc::now().to_rfc3339()
    }

    // --- KV cache ---
    pub fn kv_get(&self, key: &str) -> Result<Option<Value>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM cache_kv WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(raw.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub fn kv_set(&self, key: &str, value: &Value) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let raw = serde_json::to_string(value).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO cache_kv (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, raw, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn kv_delete(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute("DELETE FROM cache_kv WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Tasks cache ---
    pub fn replace_tasks_from_server(&self, tasks: &[Value]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let now = Self::now_iso();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM cached_tasks WHERE is_temp = 0", [])
            .map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO cached_tasks (id, data_json, is_temp, updated_at) VALUES (?1, ?2, 0, ?3)
                     ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, is_temp = 0, updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;
            for task in tasks {
                if let Some(id) = task.get("id").and_then(|v| v.as_i64()) {
                    let json = serde_json::to_string(task).map_err(|e| e.to_string())?;
                    stmt.execute(params![id, json, now])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_task(&self, id: i64, task: &Value, is_temp: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let json = serde_json::to_string(task).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO cached_tasks (id, data_json, is_temp, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, is_temp = excluded.is_temp, updated_at = excluded.updated_at",
            params![id, json, if is_temp { 1 } else { 0 }, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_task(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute("DELETE FROM cached_tasks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_tasks(&self) -> Result<Vec<Value>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare("SELECT data_json FROM cached_tasks ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            if let Ok(v) = serde_json::from_str::<Value>(&row) {
                out.push(v);
            }
        }
        Ok(out)
    }

    // --- Events cache ---
    pub fn upsert_events_from_server(&self, events: &[Value]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let now = Self::now_iso();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO cached_events (uid, calendar_id, data_json, is_temp, updated_at)
                     VALUES (?1, ?2, ?3, 0, ?4)
                     ON CONFLICT(uid) DO UPDATE SET
                        calendar_id = excluded.calendar_id,
                        data_json = excluded.data_json,
                        is_temp = 0,
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;
            for ev in events {
                let Some(uid) = ev.get("uid").and_then(|v| v.as_str()) else {
                    continue;
                };
                let key = event_cache_key(uid, ev.get("occurrence_start").and_then(|v| v.as_str()));
                let cal_id = ev
                    .get("calendar_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let json = serde_json::to_string(ev).map_err(|e| e.to_string())?;
                stmt.execute(params![key, cal_id, json, now])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_event(&self, ev: &Value, is_temp: bool) -> Result<(), String> {
        let Some(uid) = ev.get("uid").and_then(|v| v.as_str()) else {
            return Err("Event missing uid".to_string());
        };
        let key = event_cache_key(uid, ev.get("occurrence_start").and_then(|v| v.as_str()));
        let cal_id = ev
            .get("calendar_id")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let json = serde_json::to_string(ev).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "INSERT INTO cached_events (uid, calendar_id, data_json, is_temp, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(uid) DO UPDATE SET
                calendar_id = excluded.calendar_id,
                data_json = excluded.data_json,
                is_temp = excluded.is_temp,
                updated_at = excluded.updated_at",
            params![key, cal_id, json, if is_temp { 1 } else { 0 }, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_event_by_uid(&self, uid: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "DELETE FROM cached_events WHERE uid = ?1 OR substr(uid, 1, length(?1) + 2) = ?1 || '::'",
            params![uid],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_events(&self) -> Result<Vec<Value>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare("SELECT data_json FROM cached_events")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            if let Ok(v) = serde_json::from_str::<Value>(&row) {
                out.push(v);
            }
        }
        Ok(out)
    }

    pub fn replace_temp_event_uid(&self, temp_uid: &str, real_ev: &Value) -> Result<(), String> {
        self.delete_event_by_uid(temp_uid)?;
        self.upsert_event(real_ev, false)
    }

    pub fn clear_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute_batch(
            "DELETE FROM cache_kv;
             DELETE FROM cached_tasks WHERE is_temp = 0;
             DELETE FROM cached_events WHERE is_temp = 0;",
        )
        .map_err(|e| e.to_string())
    }

    // --- Outbox ---
    #[allow(clippy::too_many_arguments)]
    pub fn enqueue_outbox(
        &self,
        op_id: &str,
        method: &str,
        path: &str,
        body: Option<&Value>,
        op_type: &str,
        entity_temp_id: Option<&str>,
        entity_type: Option<&str>,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let now = Self::now_iso();
        let body_json = body
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO outbox (op_id, method, path, body_json, op_type, entity_temp_id, entity_type, status, attempts, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', 0, ?8, ?8)",
            params![op_id, method.to_uppercase(), path, body_json, op_type, entity_temp_id, entity_type, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    /// If a user creates a temp item offline and deletes it before syncing,
    /// remove the pending create + related edits so nothing hits the server.
    pub fn coalesce_delete_temp(&self, temp_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let created: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE entity_temp_id = ?1 AND status = 'pending'",
                params![temp_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if created == 0 {
            return Ok(false);
        }
        // Match only exact path/query segment boundaries so "-1" never deletes "/api/tasks/-1001"
        let mut to_delete: Vec<i64> = Vec::new();
        {
            let mut stmt = conn
                .prepare("SELECT seq, path, entity_temp_id FROM outbox")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                let (seq, path, ent) = row;
                if ent.as_deref() == Some(temp_id) || path_has_segment(&path, temp_id) {
                    to_delete.push(seq);
                }
            }
        }
        for seq in to_delete {
            conn.execute("DELETE FROM outbox WHERE seq = ?1", params![seq])
                .map_err(|e| e.to_string())?;
        }
        Ok(true)
    }

    pub fn list_outbox(&self) -> Result<Vec<OutboxItem>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT seq, op_id, method, path, body_json, op_type, entity_temp_id, entity_type, status, attempts, last_error, created_at, updated_at
                 FROM outbox ORDER BY seq ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body_raw: Option<String> = r.get(4)?;
                Ok(OutboxItem {
                    seq: r.get(0)?,
                    op_id: r.get(1)?,
                    method: r.get(2)?,
                    path: r.get(3)?,
                    body: body_raw.and_then(|s| serde_json::from_str(&s).ok()),
                    op_type: r.get(5)?,
                    entity_temp_id: r.get(6)?,
                    entity_type: r.get(7)?,
                    status: r.get(8)?,
                    attempts: r.get(9)?,
                    last_error: r.get(10)?,
                    created_at: r.get(11)?,
                    updated_at: r.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            out.push(row);
        }
        Ok(out)
    }

    pub fn next_pending_outbox(&self) -> Result<Option<OutboxItem>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.query_row(
            "SELECT seq, op_id, method, path, body_json, op_type, entity_temp_id, entity_type, status, attempts, last_error, created_at, updated_at
             FROM outbox WHERE status = 'pending' ORDER BY seq ASC LIMIT 1",
            [],
            |r| {
                let body_raw: Option<String> = r.get(4)?;
                Ok(OutboxItem {
                    seq: r.get(0)?,
                    op_id: r.get(1)?,
                    method: r.get(2)?,
                    path: r.get(3)?,
                    body: body_raw.and_then(|s| serde_json::from_str(&s).ok()),
                    op_type: r.get(5)?,
                    entity_temp_id: r.get(6)?,
                    entity_type: r.get(7)?,
                    status: r.get(8)?,
                    attempts: r.get(9)?,
                    last_error: r.get(10)?,
                    created_at: r.get(11)?,
                    updated_at: r.get(12)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn outbox_counts(&self) -> Result<SyncCounts, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE status IN ('pending','syncing')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let failed: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE status = 'failed'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(SyncCounts { pending, failed })
    }

    pub fn remove_outbox_item(&self, seq: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute("DELETE FROM outbox WHERE seq = ?1", params![seq])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_outbox_failed(&self, seq: i64, error: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "UPDATE outbox SET status = 'failed', attempts = attempts + 1, last_error = ?2, updated_at = ?3 WHERE seq = ?1",
            params![seq, error, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn retry_outbox_item(&self, seq: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "UPDATE outbox SET status = 'pending', last_error = NULL, updated_at = ?2 WHERE seq = ?1",
            params![seq, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Temp ID map ---
    pub fn record_temp_id(&self, temp_id: &str, real_id: &str, entity_type: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "INSERT INTO temp_id_map (temp_id, real_id, entity_type, created_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(temp_id) DO UPDATE SET real_id = excluded.real_id, entity_type = excluded.entity_type",
            params![temp_id, real_id, entity_type, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_temp_id_map(&self) -> Result<HashMap<String, String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare("SELECT temp_id, real_id FROM temp_id_map")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for row in rows.flatten() {
            map.insert(row.0, row.1);
        }
        Ok(map)
    }

    // --- Sync log ---
    pub fn append_log(&self, level: &str, op_type: &str, message: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "INSERT INTO sync_log (level, op_type, message, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![level, op_type, message, Self::now_iso()],
        )
        .map_err(|e| e.to_string())?;
        // Keep log bounded to last 200 entries
        let _ = conn.execute(
            "DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 200)",
            [],
        );
        Ok(())
    }

    pub fn list_logs(&self, limit: i64) -> Result<Vec<SyncLogEntry>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare("SELECT id, level, op_type, message, created_at FROM sync_log ORDER BY id DESC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |r| {
                Ok(SyncLogEntry {
                    id: r.get(0)?,
                    level: r.get(1)?,
                    op_type: r.get(2)?,
                    message: r.get(3)?,
                    created_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            out.push(row);
        }
        Ok(out)
    }

    // --- Notifications dedup ---
    pub fn was_notified(&self, key: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM notified_keys WHERE key = ?1",
            params![key],
            |_| Ok(()),
        )
        .is_ok()
    }

    pub fn mark_notified(&self, key: &str) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO notified_keys (key, notified_at) VALUES (?1, ?2)",
                params![key, Self::now_iso()],
            );
            // Bound growth
            let _ = conn.execute(
                "DELETE FROM notified_keys WHERE rowid NOT IN (SELECT rowid FROM notified_keys ORDER BY rowid DESC LIMIT 1000)",
                [],
            );
        }
    }
}

pub fn path_has_segment(path: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let is_delim = |c: char| matches!(c, '/' | '?' | '&' | '=');
    let mut start = 0;
    while let Some(pos) = path[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        let before_ok = abs == 0 || path[..abs].chars().next_back().is_some_and(is_delim);
        let after_ok = end == path.len() || path[end..].chars().next().is_some_and(is_delim);
        if before_ok && after_ok {
            return true;
        }
        start = abs + needle.len().max(1);
    }
    false
}

fn event_cache_key(uid: &str, occurrence_start: Option<&str>) -> String {
    match occurrence_start {
        Some(occ) if !occ.is_empty() => format!("{uid}::{occ}"),
        _ => uid.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn outbox_and_temp_coalesce() {
        let db = ProfileDb::open_in_memory().unwrap();
        let body = json!({"title": "Offline task"});
        db.enqueue_outbox("op-1", "POST", "/api/tasks", Some(&body), "create_task", Some("-1001"), Some("task"))
            .unwrap();
        db.enqueue_outbox("op-2", "PATCH", "/api/tasks/-1001", Some(&json!({"title": "Renamed"})), "update_task", None, None)
            .unwrap();
        assert_eq!(db.outbox_counts().unwrap().pending, 2);
        assert!(db.coalesce_delete_temp("-1001").unwrap());
        assert_eq!(db.outbox_counts().unwrap().pending, 0);
    }

    #[test]
    fn temp_id_map_and_logs() {
        let db = ProfileDb::open_in_memory().unwrap();
        db.record_temp_id("-1001", "42", "task").unwrap();
        assert_eq!(db.get_temp_id_map().unwrap().get("-1001").unwrap(), "42");
        db.append_log("warn", "update_task", "Conflict resolved LWW").unwrap();
        let logs = db.list_logs(10).unwrap();
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].level, "warn");
    }

    #[test]
    fn tasks_and_events_cache_roundtrip() {
        let db = ProfileDb::open_in_memory().unwrap();
        db.replace_tasks_from_server(&[json!({"id": 7, "title": "Read docs"})]).unwrap();
        assert_eq!(db.list_tasks().unwrap().len(), 1);
        db.upsert_event(&json!({"uid": "abc", "calendar_id": "work", "title": "Sync"}), false).unwrap();
        assert_eq!(db.list_events().unwrap().len(), 1);
        db.delete_event_by_uid("abc").unwrap();
        assert_eq!(db.list_events().unwrap().len(), 0);
    }
}
