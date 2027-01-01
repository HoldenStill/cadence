use crate::profiles::{
    clear_session_cookie, get_custom_headers, get_session_cookie, normalize_base_url,
    set_session_cookie, ServerProfile,
};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE, COOKIE, SET_COOKIE};
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

static USER_AGENT: OnceLock<String> = OnceLock::new();
static STRICT_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
static INSECURE_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();

pub fn set_user_agent(ua: impl Into<String>) {
    let _ = USER_AGENT.set(ua.into());
}

fn user_agent() -> &'static str {
    USER_AGENT
        .get()
        .map(String::as_str)
        .unwrap_or(concat!("CadenceDesktop/", env!("CARGO_PKG_VERSION")))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub status: Option<u16>,
    pub latency_ms: u64,
    pub message: String,
    pub normalized_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyResponse {
    pub ok: bool,
    pub status: u16,
    pub offline: bool,
    pub unauthorized: bool,
    pub body: Value,
    pub error: Option<String>,
}

pub fn build_client(allow_self_signed_tls: bool) -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(15))
        .pool_max_idle_per_host(8)
        .danger_accept_invalid_certs(allow_self_signed_tls)
        .user_agent(user_agent())
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

fn shared_client(allow_self_signed_tls: bool) -> Result<&'static Client, String> {
    let slot = if allow_self_signed_tls {
        &INSECURE_CLIENT
    } else {
        &STRICT_CLIENT
    };
    match slot.get_or_init(|| build_client(allow_self_signed_tls)) {
        Ok(client) => Ok(client),
        Err(err) => Err(err.clone()),
    }
}

pub async fn test_connection(
    url: &str,
    allow_self_signed_tls: bool,
    custom_headers: Option<HashMap<String, String>>,
) -> ConnectionTestResult {
    let normalized_url = match normalize_base_url(url) {
        Ok(u) => u,
        Err(e) => {
            return ConnectionTestResult {
                ok: false,
                status: None,
                latency_ms: 0,
                message: e,
                normalized_url: url.to_string(),
            }
        }
    };

    let client = match shared_client(allow_self_signed_tls) {
        Ok(c) => c,
        Err(e) => {
            return ConnectionTestResult {
                ok: false,
                status: None,
                latency_ms: 0,
                message: e,
                normalized_url,
            }
        }
    };

    let target = format!("{normalized_url}/api/health");
    let mut req = client.get(&target);
    if let Some(hdrs) = custom_headers {
        for (k, v) in hdrs {
            if let (Ok(name), Ok(val)) = (HeaderName::from_str(&k), HeaderValue::from_str(&v)) {
                req = req.header(name, val);
            }
        }
    }

    let started = Instant::now();
    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let latency_ms = started.elapsed().as_millis() as u64;
            if status == 200 {
                ConnectionTestResult {
                    ok: true,
                    status: Some(status),
                    latency_ms,
                    message: format!("Connected ({latency_ms} ms)"),
                    normalized_url,
                }
            } else if status == 503 {
                ConnectionTestResult {
                    ok: true,
                    status: Some(status),
                    latency_ms,
                    message: "Reachable, but upstream services reported degraded (503)".to_string(),
                    normalized_url,
                }
            } else {
                ConnectionTestResult {
                    ok: false,
                    status: Some(status),
                    latency_ms,
                    message: format!("Unexpected HTTP {status} from /api/health"),
                    normalized_url,
                }
            }
        }
        Err(err) => ConnectionTestResult {
            ok: false,
            status: None,
            latency_ms: started.elapsed().as_millis() as u64,
            message: format!("Could not reach server: {err}"),
            normalized_url,
        },
    }
}

fn extract_cadence_cookie(headers: &HeaderMap) -> Option<String> {
    for val in headers.get_all(SET_COOKIE).iter() {
        let Ok(s) = val.to_str() else { continue };
        // RFC 6265: only the first ';'-delimited segment is the cookie name=value pair
        if let Some(first) = s.split(';').next() {
            if let Some(rest) = first.trim().strip_prefix("cadence_session=") {
                return Some(rest.to_string());
            }
        }
    }
    None
}

pub async fn forward_request(
    profile: &ServerProfile,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> ProxyResponse {
    let client = match shared_client(profile.allow_self_signed_tls) {
        Ok(c) => c,
        Err(e) => {
            return ProxyResponse {
                ok: false,
                status: 0,
                offline: true,
                unauthorized: false,
                body: Value::Null,
                error: Some(e),
            }
        }
    };

    let http_method = match Method::from_str(&method.to_uppercase()) {
        Ok(m) => m,
        Err(e) => {
            return ProxyResponse {
                ok: false,
                status: 400,
                offline: false,
                unauthorized: false,
                body: Value::Null,
                error: Some(format!("Invalid HTTP method: {e}")),
            }
        }
    };

    let base = profile.url.trim_end_matches('/');
    let rel = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    let target = format!("{base}{rel}");

    let mut req = client.request(http_method, &target);

    if let Some(cookie_val) = get_session_cookie(&profile.id) {
        if !cookie_val.is_empty() {
            req = req.header(COOKIE, format!("cadence_session={cookie_val}"));
        }
    }

    if profile.has_custom_headers {
        for (k, v) in get_custom_headers(&profile.id) {
            if let (Ok(name), Ok(val)) = (HeaderName::from_str(&k), HeaderValue::from_str(&v)) {
                req = req.header(name, val);
            }
        }
    }

    if let Some(payload) = body {
        req = req.header(CONTENT_TYPE, "application/json").json(&payload);
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(err) => {
            return ProxyResponse {
                ok: false,
                status: 0,
                offline: true,
                unauthorized: false,
                body: Value::Null,
                error: Some(err.to_string()),
            }
        }
    };

    let status = resp.status().as_u16();
    if let Some(new_cookie) = extract_cadence_cookie(resp.headers()) {
        if new_cookie.is_empty() || path.starts_with("/api/auth/logout") {
            clear_session_cookie(&profile.id);
        } else {
            let _ = set_session_cookie(&profile.id, &new_cookie);
        }
    } else if path.starts_with("/api/auth/logout") && status < 400 {
        clear_session_cookie(&profile.id);
    }

    let text = resp.text().await.unwrap_or_default();
    let parsed_body: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
        if text.is_empty() {
            Value::Null
        } else {
            Value::String(text.clone())
        }
    });

    if (200..300).contains(&status) {
        ProxyResponse {
            ok: true,
            status,
            offline: false,
            unauthorized: false,
            body: parsed_body,
            error: None,
        }
    } else {
        let error_msg = parsed_body
            .get("detail")
            .or_else(|| parsed_body.get("error"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("Request failed ({status})"));
        ProxyResponse {
            ok: false,
            status,
            offline: false,
            unauthorized: status == 401,
            body: parsed_body,
            error: Some(error_msg),
        }
    }
}
