import { FormEvent, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Server, ShieldCheck } from "lucide-react";
import { type ConnectionTestResult } from "../../desktop/bridge";
import { iosBridge } from "../bridge";

interface IosOnboardingProps {
  onConnected: () => void;
}

export function IosOnboarding({ onConnected }: IosOnboardingProps) {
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
      const res = await iosBridge.testConnection(url, allowSelfSigned, buildHeaders());
      setTestResult(res);
      if (res.ok) {
        setUrl(res.normalized_url);
        iosBridge.haptic("success");
      } else {
        iosBridge.haptic("warning");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection test failed");
      iosBridge.haptic("error");
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await iosBridge.upsertProfile({
        name: name.trim() || "My Cadence",
        url,
        allow_self_signed_tls: allowSelfSigned,
        custom_headers: buildHeaders(),
        activate: true,
      });
      iosBridge.haptic("success");
      onConnected();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save server");
      iosBridge.haptic("error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="ios-auth-shell">
      <form className="ios-auth-card" onSubmit={(e) => void handleSave(e)}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="brand-dot" style={{ width: 12, height: 12 }} />
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em" }}>
            Cadence
          </h1>
        </div>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.45, color: "var(--text-muted)" }}>
          Connect to your self-hosted Cadence server over HTTPS, LAN, or Tailscale. Offline SQLite
          cache and write queue are built in.
        </p>

        <label className="field">
          <span className="field-label">Server name</span>
          <input
            className="input input-full"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Home / Work"
          />
        </label>

        <label className="field">
          <span className="field-label">Server URL</span>
          <input
            className="input input-full"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setTestResult(null);
            }}
            placeholder="https://cadence.example.com"
            required
          />
        </label>

        <button
          type="button"
          className="btn btn-ghost"
          style={{ justifyContent: "flex-start", paddingLeft: 0, fontSize: 13 }}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          Advanced (self-signed TLS / header)
        </button>

        {showAdvanced && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                fontSize: 13,
              }}
            >
              <span>Allow self-signed TLS cert</span>
              <input
                type="checkbox"
                className="ios-switch"
                checked={allowSelfSigned}
                onChange={(e) => setAllowSelfSigned(e.target.checked)}
              />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <input
                className="input input-full"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="Header name"
                value={headerKey}
                onChange={(e) => setHeaderKey(e.target.value)}
              />
              <input
                className="input input-full"
                autoCapitalize="none"
                autoCorrect="off"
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
              fontSize: 13,
              color: testResult.ok ? "#30d158" : "var(--danger)",
            }}
          >
            {testResult.ok && <CheckCircle2 size={15} />}
            <span>{testResult.message}</span>
          </div>
        )}

        {error && <div className="error-text">{error}</div>}

        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="btn"
            style={{ flex: 1, minHeight: 44, borderRadius: 12 }}
            disabled={testing || !url.trim()}
            onClick={() => void handleTest()}
          >
            <Server size={15} />
            {testing ? "Testing…" : "Test"}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            style={{ flex: 1, minHeight: 44, borderRadius: 12 }}
            disabled={saving || !url.trim()}
          >
            {saving ? "Connecting…" : "Connect"}
          </button>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 8,
            fontSize: 12,
            color: "var(--text-muted)",
            lineHeight: 1.4,
          }}
        >
          <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            iOS may ask for Local Network permission when connecting to LAN or Tailscale addresses.
          </span>
        </div>
      </form>
    </div>
  );
}
