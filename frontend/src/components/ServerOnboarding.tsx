import { FormEvent, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, HardDrive, Server } from "lucide-react";
import { desktop, type ConnectionTestResult } from "../desktop/bridge";
import { DesktopTitlebarOverlay } from "./WindowControls";

interface ServerOnboardingProps {
  onConnected: () => void;
  onOpenLocalSetup: () => void;
}

export function ServerOnboarding({ onConnected, onOpenLocalSetup }: ServerOnboardingProps) {
  const [name, setName] = useState("My Cadence");
  const [url, setUrl] = useState("");
  const [allowSelfSigned, setAllowSelfSigned] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [headerKey, setHeaderKey] = useState("");
  const [headerVal, setHeaderVal] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function buildHeaders(): Record<string, string> | undefined {
    if (!headerKey.trim() || !headerVal.trim()) return undefined;
    return { [headerKey.trim()]: headerVal.trim() };
  }

  async function handleTest() {
    setError(null);
    setTesting(true);
    try {
      const res = await desktop.testConnection(url, allowSelfSigned, buildHeaders());
      setTestResult(res);
      if (res.ok) setUrl(res.normalized_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed");
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await desktop.upsertProfile({
        name: name.trim() || "My Cadence",
        kind: "remote",
        url,
        allow_self_signed_tls: allowSelfSigned,
        custom_headers: buildHeaders(),
        activate: true,
      });
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save server profile");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="login-shell">
      <DesktopTitlebarOverlay />
      <form className="login-card" style={{ maxWidth: 420 }} onSubmit={(e) => void handleSave(e)}>
        <div className="brand-mark">
          <span className="brand-dot" />
          <span>Cadence Desktop</span>
        </div>
        <div style={{ color: "var(--text-muted)", fontSize: 13, lineHeight: 1.45 }}>
          Point Cadence at your server URL. Your existing Cadence instance works out of the box—no
          server changes required. Offline cache &amp; write queue are built in.
        </div>

        <label className="field">
          <span className="field-label">Profile name</span>
          <input
            className="input input-full"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Home / Work"
          />
        </label>

        <label className="field">
          <span className="field-label">Cadence Server URL</span>
          <input
            className="input input-full"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setTestResult(null);
            }}
            placeholder="https://cadence.example.com"
            autoFocus
            required
          />
        </label>

        <button
          type="button"
          className="btn btn-ghost"
          style={{ justifyContent: "flex-start", paddingLeft: 0, fontSize: 12 }}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Advanced options (TLS / custom header)
        </button>

        {showAdvanced && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingLeft: 4 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={allowSelfSigned}
                onChange={(e) => setAllowSelfSigned(e.target.checked)}
              />
              Allow self-signed TLS certificate (LAN / Tailscale)
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <input
                className="input input-full"
                placeholder="Header name (optional)"
                value={headerKey}
                onChange={(e) => setHeaderKey(e.target.value)}
              />
              <input
                className="input input-full"
                placeholder="Header value"
                value={headerVal}
                onChange={(e) => setHeaderVal(e.target.value)}
              />
            </div>
          </div>
        )}

        {testResult && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: testResult.ok ? "var(--status-done)" : "var(--danger)",
            }}
          >
            {testResult.ok && <CheckCircle2 size={14} />}
            <span>{testResult.message}</span>
          </div>
        )}

        {error && <div className="error-text">{error}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="btn"
            style={{ flex: 1 }}
            disabled={testing || !url.trim()}
            onClick={() => void handleTest()}
          >
            <Server size={14} />
            {testing ? "Testing…" : "Test connection"}
          </button>
          <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={saving || !url.trim()}>
            {saving ? "Connecting…" : "Save & Connect"}
          </button>
        </div>

        <button
          type="button"
          className="btn btn-ghost"
          style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}
          onClick={onOpenLocalSetup}
        >
          <HardDrive size={13} />
          Want standalone offline mode without a server?
        </button>
      </form>
    </div>
  );
}
