import { FormEvent, useState } from "react";
import { api } from "../api/client";
import { DesktopTitlebarOverlay } from "./WindowControls";

interface LoginScreenProps {
  onSuccess: () => void;
}

export function LoginScreen({ onSuccess }: LoginScreenProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <DesktopTitlebarOverlay />
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="brand-mark">
          <span className="brand-dot" />
          <span>Cadence</span>
        </div>
        <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
          Enter your workspace password to continue.
        </div>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            id="cadence-password"
            name="password"
            type="password"
            autoComplete="current-password"
            className="input input-full"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            required
          />
        </label>
        {error && <div className="error-text">{error}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Signing in..." : "Sign in"}
        </button>
      </form>
    </div>
  );
}
