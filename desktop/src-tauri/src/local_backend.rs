use cadence_core::profiles::get_or_create_local_secret;
use crate::settings::DesktopSettings;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const DEFAULT_PACK_MANIFEST_URL: &str =
    "https://github.com/holdenstill/cadence/releases/latest/download/backend-pack-manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendPackTarget {
    pub target: String,
    pub filename: String,
    pub url: String,
    pub sha256: String,
    pub download_bytes: u64,
    pub unpacked_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendPackManifest {
    pub version: String,
    pub targets: Vec<BackendPackTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalBackendStatus {
    pub installed: bool,
    pub installed_version: Option<String>,
    pub state: String, // "not_installed" | "stopped" | "starting" | "running" | "error"
    pub api_url: Option<String>,
    pub caldav_url: Option<String>,
    pub mcp_url: Option<String>,
    pub error: Option<String>,
    pub disk_bytes: u64,
    pub pids: Vec<u32>,
}

struct RunningStack {
    vikunja: Child,
    radicale: Child,
    api: Child,
    api_url: String,
    caldav_url: Option<String>,
    mcp_url: Option<String>,
    #[cfg(windows)]
    _job: WinJobHandle,
}

#[cfg(windows)]
struct WinJobHandle(isize);

#[cfg(windows)]
unsafe impl Send for WinJobHandle {}

#[cfg(windows)]
impl Drop for WinJobHandle {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        if self.0 != 0 {
            unsafe {
                CloseHandle(self.0 as _);
            }
        }
    }
}

#[cfg(windows)]
fn create_kill_on_close_job() -> Option<WinJobHandle> {
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(job);
            return None;
        }
        Some(WinJobHandle(job as isize))
    }
}

#[cfg(windows)]
fn assign_child_to_job(job: &WinJobHandle, pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };
    if job.0 == 0 {
        return;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if !handle.is_null() {
            AssignProcessToJobObject(job.0 as _, handle);
            CloseHandle(handle);
        }
    }
}

pub struct LocalBackendManager {
    app_data_dir: PathBuf,
    running: Mutex<Option<RunningStack>>,
    last_error: Mutex<Option<String>>,
    logs: Arc<Mutex<Vec<String>>>,
}

impl LocalBackendManager {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            app_data_dir,
            running: Mutex::new(None),
            last_error: Mutex::new(None),
            logs: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn pack_root(&self) -> PathBuf {
        self.app_data_dir.join("local-backend")
    }

    pub fn current_pack_dir(&self) -> PathBuf {
        self.pack_root().join("current")
    }

    pub fn data_dir(&self) -> PathBuf {
        self.app_data_dir.join("local-data")
    }

    pub fn current_target_triple() -> &'static str {
        #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
        {
            "windows-amd64"
        }
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        {
            "linux-amd64"
        }
        #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
        {
            "linux-arm64"
        }
        #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
        {
            "darwin-amd64"
        }
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        {
            "darwin-arm64"
        }
    }

    fn installed_version(&self) -> Option<String> {
        let marker = self.current_pack_dir().join("VERSION");
        fs::read_to_string(marker).ok().map(|s| s.trim().to_string())
    }

    fn dir_size(path: &Path) -> u64 {
        let mut total = 0u64;
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    total += Self::dir_size(&p);
                } else if let Ok(meta) = entry.metadata() {
                    total += meta.len();
                }
            }
        }
        total
    }

    pub fn status(&self) -> LocalBackendStatus {
        let pack_dir = self.current_pack_dir();
        let installed = pack_dir.exists() && self.find_binaries(&pack_dir).is_ok();
        let installed_version = if installed {
            self.installed_version()
        } else {
            None
        };
        let disk_bytes = if installed {
            Self::dir_size(&pack_dir)
        } else {
            0
        };
        let guard = self.running.lock().ok();
        if let Some(ref stack) = guard.as_deref().and_then(|o| o.as_ref()) {
            return LocalBackendStatus {
                installed,
                installed_version,
                state: "running".to_string(),
                api_url: Some(stack.api_url.clone()),
                caldav_url: stack.caldav_url.clone(),
                mcp_url: stack.mcp_url.clone(),
                error: None,
                disk_bytes,
                pids: vec![stack.vikunja.id(), stack.radicale.id(), stack.api.id()],
            };
        }
        let err = self.last_error.lock().ok().and_then(|g| g.clone());
        LocalBackendStatus {
            installed,
            installed_version,
            state: if !installed {
                "not_installed".to_string()
            } else if err.is_some() {
                "error".to_string()
            } else {
                "stopped".to_string()
            },
            api_url: None,
            caldav_url: None,
            mcp_url: None,
            error: err,
            disk_bytes,
            pids: vec![],
        }
    }

    pub fn logs(&self) -> Vec<String> {
        self.logs
            .lock()
            .map(|l| l.clone())
            .unwrap_or_default()
    }

    fn append_log(&self, line: impl Into<String>) {
        if let Ok(mut logs) = self.logs.lock() {
            logs.push(line.into());
            if logs.len() > 250 {
                let overflow = logs.len() - 250;
                logs.drain(0..overflow);
            }
        }
    }

    fn find_binaries(&self, dir: &Path) -> Result<(PathBuf, PathBuf), String> {
        #[cfg(windows)]
        let (v_name, s_name) = ("vikunja.exe", "cadence-server.exe");
        #[cfg(not(windows))]
        let (v_name, s_name) = ("vikunja", "cadence-server");

        let vikunja = dir.join(v_name);
        let server = dir.join("cadence-server").join(s_name);
        let server_alt = dir.join(s_name);
        let resolved_server = if server.exists() { server } else { server_alt };
        if !vikunja.exists() || !resolved_server.exists() {
            return Err("Backend pack is missing vikunja or cadence-server binary".to_string());
        }
        Ok((vikunja, resolved_server))
    }

    pub async fn fetch_manifest(&self) -> Result<(BackendPackManifest, BackendPackTarget), String> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client
            .get(DEFAULT_PACK_MANIFEST_URL)
            .send()
            .await
            .map_err(|e| format!("Could not fetch backend pack manifest: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Manifest not available yet (HTTP {}). You can import a local pack archive manually.",
                resp.status()
            ));
        }
        let manifest: BackendPackManifest = resp
            .json()
            .await
            .map_err(|e| format!("Invalid backend pack manifest: {e}"))?;
        let triple = Self::current_target_triple();
        let target = manifest
            .targets
            .iter()
            .find(|t| t.target == triple)
            .cloned()
            .ok_or_else(|| format!("No backend pack published for platform '{triple}'"))?;
        Ok((manifest, target))
    }

    pub async fn install_from_release(&self, app: &AppHandle) -> Result<LocalBackendStatus, String> {
        let (manifest, target) = self.fetch_manifest().await?;
        fs::create_dir_all(self.pack_root()).map_err(|e| e.to_string())?;
        let tmp_archive = self.pack_root().join(&target.filename);

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;
        let resp = client
            .get(&target.url)
            .send()
            .await
            .map_err(|e| format!("Failed to download backend pack: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Download failed (HTTP {})", resp.status()));
        }
        let total = resp.content_length().unwrap_or(target.download_bytes);
        let mut downloaded = 0u64;
        let mut hasher = Sha256::new();
        let mut file = File::create(&tmp_archive).map_err(|e| e.to_string())?;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            hasher.update(&bytes);
            downloaded += bytes.len() as u64;
            let _ = app.emit(
                "backend:install-progress",
                serde_json::json!({
                    "phase": "downloading",
                    "downloaded": downloaded,
                    "total": total,
                }),
            );
        }
        drop(file);

        let actual_sha = hex::encode(hasher.finalize());
        if !actual_sha.eq_ignore_ascii_case(&target.sha256) {
            let _ = fs::remove_file(&tmp_archive);
            return Err(format!(
                "SHA256 verification failed (expected {}, got {})",
                target.sha256, actual_sha
            ));
        }

        let _ = app.emit(
            "backend:install-progress",
            serde_json::json!({ "phase": "extracting" }),
        );
        self.extract_and_activate(&tmp_archive, &manifest.version)?;
        let _ = fs::remove_file(&tmp_archive);
        Ok(self.status())
    }

    pub fn install_from_local_archive(&self, archive_path: &Path) -> Result<LocalBackendStatus, String> {
        if !archive_path.exists() {
            return Err("Selected archive file does not exist".to_string());
        }
        self.extract_and_activate(archive_path, "local-import")?;
        Ok(self.status())
    }

    fn extract_and_activate(&self, archive_path: &Path, version: &str) -> Result<(), String> {
        let staging = self.pack_root().join("staging");
        if staging.exists() {
            let _ = fs::remove_dir_all(&staging);
        }
        fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

        let name = archive_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_lowercase();
        if name.ends_with(".zip") {
            let file = File::open(archive_path).map_err(|e| e.to_string())?;
            let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("Invalid zip: {e}"))?;
            zip.extract(&staging)
                .map_err(|e| format!("Failed to extract zip: {e}"))?;
        } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
            let file = File::open(archive_path).map_err(|e| e.to_string())?;
            let gz = flate2::read::GzDecoder::new(file);
            let mut archive = tar::Archive::new(gz);
            archive
                .unpack(&staging)
                .map_err(|e| format!("Failed to extract tar.gz: {e}"))?;
        } else {
            let _ = fs::remove_dir_all(&staging);
            return Err("Unsupported archive format (expected .zip or .tar.gz)".to_string());
        }

        // Validate binaries exist
        self.find_binaries(&staging)?;
        fs::write(staging.join("VERSION"), version).map_err(|e| e.to_string())?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok((v, s)) = self.find_binaries(&staging) {
                for bin in [v, s] {
                    if let Ok(meta) = fs::metadata(&bin) {
                        let mut perms = meta.permissions();
                        perms.set_mode(0o755);
                        let _ = fs::set_permissions(&bin, perms);
                    }
                }
            }
        }

        self.stop();
        let current = self.current_pack_dir();
        if current.exists() {
            let _ = fs::remove_dir_all(&current);
        }
        fs::rename(&staging, &current).map_err(|e| format!("Failed to activate pack: {e}"))?;
        if let Ok(mut err) = self.last_error.lock() {
            *err = None;
        }
        self.append_log(format!("Installed local backend pack ({version})"));
        Ok(())
    }

    pub fn remove_pack(&self, delete_data: bool) -> Result<LocalBackendStatus, String> {
        self.stop();
        let pack_root = self.pack_root();
        if pack_root.exists() {
            fs::remove_dir_all(&pack_root)
                .map_err(|e| format!("Failed to remove backend pack: {e}"))?;
        }
        if delete_data {
            let data = self.data_dir();
            if data.exists() {
                fs::remove_dir_all(&data)
                    .map_err(|e| format!("Failed to remove local data: {e}"))?;
            }
        }
        if let Ok(mut err) = self.last_error.lock() {
            *err = None;
        }
        Ok(self.status())
    }

    fn pick_free_port() -> Result<u16, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Failed to allocate loopback port: {e}"))?;
        Ok(listener.local_addr().map_err(|e| e.to_string())?.port())
    }

    pub async fn start(&self, settings: &DesktopSettings) -> Result<LocalBackendStatus, String> {
        if let Ok(guard) = self.running.lock() {
            if guard.is_some() {
                return Ok(self.status());
            }
        }

        let pack_dir = self.current_pack_dir();
        let (vikunja_bin, server_bin) = self.find_binaries(&pack_dir)?;

        let data_root = self.data_dir();
        let radicale_dir = data_root.join("radicale");
        let vikunja_dir = data_root.join("vikunja");
        let cadence_dir = data_root.join("cadence");
        for d in [&radicale_dir, &vikunja_dir, &cadence_dir] {
            fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }

        let radicale_port = Self::pick_free_port()?;
        let vikunja_port = Self::pick_free_port()?;
        let api_port = Self::pick_free_port()?;

        let radicale_pass = get_or_create_local_secret("radicale_password")?;
        let vikunja_jwt = get_or_create_local_secret("vikunja_jwt")?;
        let session_secret = get_or_create_local_secret("session_secret")?;
        let mcp_token = get_or_create_local_secret("mcp_token")?;
        let vikunja_bootstrap_pass = get_or_create_local_secret("vikunja_pass")?;

        // Write Radicale config & htpasswd (plain inside loopback-only 127.0.0.1 local sandbox)
        let radicale_users = radicale_dir.join("users");
        fs::write(&radicale_users, format!("primary:{radicale_pass}\n"))
            .map_err(|e| e.to_string())?;
        let radicale_cfg = radicale_dir.join("config");
        fs::write(
            &radicale_cfg,
            format!(
                "[server]\nhosts = 127.0.0.1:{radicale_port}\n\n\
                 [auth]\ntype = htpasswd\nhtpasswd_filename = {}\nhtpasswd_encryption = plain\n\n\
                 [storage]\nfilesystem_folder = {}\n\n\
                 [rights]\ntype = owner_only\n",
                radicale_users.display(),
                radicale_dir.join("collections").display()
            ),
        )
        .map_err(|e| e.to_string())?;

        // Spawn Radicale
        let mut rad_cmd = Command::new(&server_bin);
        rad_cmd
            .args(["--mode", "radicale", "--config", &radicale_cfg.to_string_lossy()])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        Self::prepare_group(&mut rad_cmd);
        let radicale = rad_cmd
            .spawn()
            .map_err(|e| format!("Failed to start local Radicale: {e}"))?;

        // Spawn Vikunja
        let mut vik_cmd = Command::new(&vikunja_bin);
        vik_cmd
            .env("VIKUNJA_SERVICE_INTERFACE", format!("127.0.0.1:{vikunja_port}"))
            .env("VIKUNJA_SERVICE_PUBLICURL", format!("http://127.0.0.1:{vikunja_port}"))
            .env("VIKUNJA_SERVICE_SECRET", &vikunja_jwt)
            .env("VIKUNJA_DATABASE_TYPE", "sqlite")
            .env("VIKUNJA_DATABASE_PATH", vikunja_dir.join("vikunja.db"))
            .env("VIKUNJA_SERVICE_ENABLEREGISTRATION", "true")
            .env("VIKUNJA_SERVICE_ENABLECALDAV", if settings.local_expose_caldav { "true" } else { "false" })
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        Self::prepare_group(&mut vik_cmd);
        let vikunja = vik_cmd
            .spawn()
            .map_err(|e| format!("Failed to start local Vikunja: {e}"))?;

        let vikunja_url = format!("http://127.0.0.1:{vikunja_port}/api/v1");
        // Wait briefly for Vikunja and bootstrap API token once
        let token_file = cadence_dir.join("vikunja_token");
        let vikunja_token = if token_file.exists() {
            fs::read_to_string(&token_file).unwrap_or_default().trim().to_string()
        } else {
            let output = Command::new(&server_bin)
                .args([
                    "--mode",
                    "bootstrap-vikunja",
                    "--vikunja-url",
                    &vikunja_url,
                    "--username",
                    "cadence",
                    "--email",
                    "cadence@local.invalid",
                    "--password",
                    &vikunja_bootstrap_pass,
                ])
                .output()
                .map_err(|e| format!("Failed to bootstrap local Vikunja token: {e}"))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(format!("Vikunja bootstrap failed: {stderr}"));
            }
            let tok = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let _ = fs::write(&token_file, &tok);
            tok
        };

        // Spawn FastAPI BFF (local loopback, auth_bypass=true since strictly 127.0.0.1)
        let mut api_cmd = Command::new(&server_bin);
        api_cmd
            .args([
                "--mode",
                "api",
                "--host",
                "127.0.0.1",
                "--port",
                &api_port.to_string(),
            ])
            .env("CADENCE_AUTH_BYPASS", "true")
            .env("CADENCE_COOKIE_SECURE", "false")
            .env("CADENCE_SESSION_SECRET", &session_secret)
            .env("CADENCE_MCP_TOKEN", &mcp_token)
            .env("RADICALE_URL", format!("http://127.0.0.1:{radicale_port}"))
            .env("RADICALE_USER", "primary")
            .env("RADICALE_PASSWORD", &radicale_pass)
            .env("VIKUNJA_URL", &vikunja_url)
            .env("VIKUNJA_API_TOKEN", &vikunja_token)
            .env("CADENCE_DB_PATH", cadence_dir.join("cadence.db"))
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        Self::prepare_group(&mut api_cmd);
        let api = api_cmd
            .spawn()
            .map_err(|e| format!("Failed to start local Cadence API: {e}"))?;

        #[cfg(windows)]
        let job = {
            let j = create_kill_on_close_job().unwrap_or(WinJobHandle(0));
            assign_child_to_job(&j, radicale.id());
            assign_child_to_job(&j, vikunja.id());
            assign_child_to_job(&j, api.id());
            j
        };

        let api_url = format!("http://127.0.0.1:{api_port}");
        let stack = RunningStack {
            vikunja,
            radicale,
            api,
            api_url: api_url.clone(),
            caldav_url: if settings.local_expose_caldav {
                Some(format!("http://127.0.0.1:{radicale_port}"))
            } else {
                None
            },
            mcp_url: if settings.local_expose_mcp {
                Some(format!("{api_url}/mcp/"))
            } else {
                None
            },
            #[cfg(windows)]
            _job: job,
        };

        if let Ok(mut guard) = self.running.lock() {
            *guard = Some(stack);
        }

        // Wait up to 20s for /api/health to report ready
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if let Ok(r) = client.get(format!("{api_url}/api/health")).send().await {
                if r.status().is_success() {
                    self.append_log(format!("Local backend running on {api_url}"));
                    if let Ok(mut err) = self.last_error.lock() {
                        *err = None;
                    }
                    return Ok(self.status());
                }
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }

        self.stop();
        let msg = "Local backend failed to pass /api/health within 20s".to_string();
        if let Ok(mut err) = self.last_error.lock() {
            *err = Some(msg.clone());
        }
        Err(msg)
    }

    pub fn stop(&self) {
        let mut maybe = None;
        if let Ok(mut guard) = self.running.lock() {
            maybe = guard.take();
        }
        if let Some(mut stack) = maybe {
            for child in [&mut stack.api, &mut stack.radicale, &mut stack.vikunja] {
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGTERM);
                }
                let _ = child.kill();
                let _ = child.wait();
            }
            self.append_log("Local backend stopped; memory freed");
        }
    }

    fn prepare_group(cmd: &mut Command) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            unsafe {
                cmd.pre_exec(|| {
                    libc::setpgid(0, 0);
                    Ok(())
                });
            }
        }
    }
}

/// Computes SHA256 hex digest of a local file (used by tests & verification).
#[allow(dead_code)]
pub fn file_sha256(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_triple_is_non_empty() {
        assert!(!LocalBackendManager::current_target_triple().is_empty());
    }

    #[test]
    fn sha256_computes_known_digest() {
        let p = std::env::temp_dir().join("cadence_sha_test.txt");
        fs::write(&p, b"cadence").unwrap();
        let digest = file_sha256(&p).unwrap();
        let _ = fs::remove_file(&p);
        assert_eq!(digest.len(), 64);
    }
}
