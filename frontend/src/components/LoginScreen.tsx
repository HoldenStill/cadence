import { FormEvent, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api } from "../api/client";
import { DesktopTitlebarOverlay } from "./WindowControls";

interface LoginScreenProps {
  onSuccess: () => void;
}

export function LoginScreen({ onSuccess }: LoginScreenProps) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password.trim()) {
      setError("Please enter your password");
      return;
    }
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
      <form className="login-card" onSubmit={handleSubmit} noValidate>
        <div className="brand-mark">
          <span className="brand-dot" />
          <span>Cadence</span>
        </div>
        <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
          Enter your workspace password to continue.
        </div>
        <label className="field">
          <span className="field-label">Password</span>
          <div className="password-field-wrap">
            <input
              id="cadence-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              className="input input-full"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-ghost btn-icon password-toggle-btn"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              title={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>
        {error && <div className="error-text" role="alert">{error}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Signing in..." : "Sign in"}
        </button>
      </form>
    </div>
  );
}
