use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

const DEFAULT_KEYRING_SERVICE: &str = "com.cadence.desktop";

static KEYRING_SERVICE: OnceLock<String> = OnceLock::new();
static FALLBACK_SECRETS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

pub fn set_keyring_service(service: impl Into<String>) {
    let _ = KEYRING_SERVICE.set(service.into());
}

fn keyring_service() -> &'static str {
    KEYRING_SERVICE
        .get()
        .map(String::as_str)
        .unwrap_or(DEFAULT_KEYRING_SERVICE)
}

fn memory_fallback() -> &'static Mutex<HashMap<String, String>> {
    FALLBACK_SECRETS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProfileKind {
    Remote,
    Local,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub kind: ProfileKind,
    pub url: String,
    #[serde(default)]
    pub allow_self_signed_tls: bool,
    #[serde(default)]
    pub has_custom_headers: bool,
    #[serde(default)]
    pub last_synced_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ProfilesStore {
    pub active_profile_id: Option<String>,
    pub profiles: Vec<ServerProfile>,
}

impl ProfilesStore {
    pub fn active_profile(&self) -> Option<&ServerProfile> {
        let id = self.active_profile_id.as_deref()?;
        self.profiles.iter().find(|p| p.id == id)
    }

    pub fn active_profile_mut(&mut self) -> Option<&mut ServerProfile> {
        let id = self.active_profile_id.clone()?;
        self.profiles.iter_mut().find(|p| p.id == id)
    }
}

pub fn profiles_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("profiles.json")
}

pub fn profile_db_path(app_data_dir: &Path, profile_id: &str) -> PathBuf {
    app_data_dir.join("profiles").join(format!("{profile_id}.db"))
}

pub fn load_profiles(app_data_dir: &Path) -> ProfilesStore {
    let path = profiles_path(app_data_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return ProfilesStore::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_profiles(app_data_dir: &Path, store: &ProfilesStore) -> Result<(), String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app data dir: {e}"))?;
    let path = profiles_path(app_data_dir);
    let raw = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize profiles: {e}"))?;
    fs::write(&path, raw).map_err(|e| format!("Failed to write profiles: {e}"))
}

pub fn normalize_base_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Server URL cannot be empty".to_string());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = url::Url::parse(&with_scheme).map_err(|e| format!("Invalid server URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme '{other}' (use http or https)")),
    }
    if parsed.host_str().is_none() {
        return Err("Server URL must include a host".to_string());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub fn new_profile_id() -> String {
    Uuid::new_v4().simple().to_string()[..12].to_string()
}

fn secret_get(account: &str) -> Option<String> {
    if let Ok(entry) = Entry::new(keyring_service(), account) {
        if let Ok(val) = entry.get_password() {
            return Some(val);
        }
    }
    memory_fallback().lock().ok()?.get(account).cloned()
}

fn secret_set(account: &str, value: &str) -> Result<(), String> {
    match Entry::new(keyring_service(), account) {
        Ok(entry) => match entry.set_password(value) {
            Ok(()) => {
                if let Ok(mut mem) = memory_fallback().lock() {
                    mem.remove(account);
                }
                Ok(())
            }
            Err(e) => {
                // On iOS simulators or unusual sideload contexts lacking keychain access group
                // (-34018), retain the secret in RAM for the current session without writing plaintext to disk.
                eprintln!("[cadence-core] Keychain write failed for '{account}': {e}");
                if let Ok(mut mem) = memory_fallback().lock() {
                    mem.insert(account.to_string(), value.to_string());
                }
                Ok(())
            }
        },
        Err(e) => {
            eprintln!("[cadence-core] Keyring init failed for '{account}': {e}");
            if let Ok(mut mem) = memory_fallback().lock() {
                mem.insert(account.to_string(), value.to_string());
            }
            Ok(())
        }
    }
}

fn secret_delete(account: &str) {
    if let Ok(entry) = Entry::new(keyring_service(), account) {
        let _ = entry.delete_credential();
    }
    if let Ok(mut mem) = memory_fallback().lock() {
        mem.remove(account);
    }
}

pub fn get_session_cookie(profile_id: &str) -> Option<String> {
    secret_get(&format!("session:{profile_id}"))
}

pub fn set_session_cookie(profile_id: &str, cookie_value: &str) -> Result<(), String> {
    secret_set(&format!("session:{profile_id}"), cookie_value)
}

pub fn clear_session_cookie(profile_id: &str) {
    secret_delete(&format!("session:{profile_id}"));
}

pub fn get_custom_headers(profile_id: &str) -> HashMap<String, String> {
    let Some(raw) = secret_get(&format!("headers:{profile_id}")) else {
        return HashMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn set_custom_headers(
    profile_id: &str,
    headers: &HashMap<String, String>,
) -> Result<(), String> {
    let account = format!("headers:{profile_id}");
    if headers.is_empty() {
        secret_delete(&account);
        return Ok(());
    }
    let raw = serde_json::to_string(headers)
        .map_err(|e| format!("Failed to serialize custom headers: {e}"))?;
    secret_set(&account, &raw)
}

pub fn delete_profile_secrets(profile_id: &str) {
    clear_session_cookie(profile_id);
    secret_delete(&format!("headers:{profile_id}"));
}

pub fn get_or_create_local_secret(name: &str) -> Result<String, String> {
    let account = format!("local:{name}");
    if let Some(existing) = secret_get(&account) {
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    use rand::RngCore;
    let mut bytes = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let generated = hex_encode(&bytes);
    let _ = secret_set(&account, &generated);
    Ok(generated)
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls() {
        assert_eq!(
            normalize_base_url("cadence.example.com/").unwrap(),
            "https://cadence.example.com"
        );
        assert_eq!(
            normalize_base_url("http://100.64.0.10:8000///").unwrap(),
            "http://100.64.0.10:8000"
        );
        assert!(normalize_base_url("").is_err());
        assert!(normalize_base_url("ftp://example.com").is_err());
    }
}
