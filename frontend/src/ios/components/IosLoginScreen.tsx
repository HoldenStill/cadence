import { FormEvent, useState } from "react";
import { api } from "../../api/client";
import { iosBridge } from "../bridge";

interface IosLoginScreenProps {
  serverUrl?: string;
  onSuccess: () => void;
  onChangeServer: () => void;
}

export function IosLoginScreen({ serverUrl, onSuccess, onChangeServer }: IosLoginScreenProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.login(password);
      iosBridge.haptic("success");
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
      iosBridge.haptic("error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ios-auth-shell">
      <form className="ios-auth-card" onSubmit={(e) => void handleSubmit(e)}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="brand-dot" style={{ width: 12, height: 12 }} />
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em" }}>
            Sign in
          </h1>
        </div>
        <div style={{ fontSize: 13.5, color: "var(--text-muted)", lineHeight: 1.4 }}>
          {serverUrl ? `Connected to ${serverUrl}` : "Enter your workspace password to continue."}
        </div>

        <label className="field">
          <span className="field-label">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            className="input input-full"
            style={{ minHeight: 44, borderRadius: 12 }}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>

        {error && <div className="error-text">{error}</div>}

        <button
          type="submit"
          className="btn btn-primary"
          style={{ minHeight: 44, borderRadius: 12 }}
          disabled={busy}
        >
          {busy ? "Signing in…" : "Continue"}
        </button>

        <button
          type="button"
          className="btn btn-ghost"
          style={{ fontSize: 13, color: "var(--text-muted)" }}
          onClick={onChangeServer}
        >
          Switch or edit server URL
        </button>
      </form>
    </div>
  );
}
