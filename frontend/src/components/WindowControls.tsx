import { useEffect, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { desktop, isTauriRuntime } from "../desktop/bridge";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const syncMax = () => {
      void desktop.isWindowMaximized().then((m) => {
        if (active) setMaximized(m);
      });
    };
    syncMax();
    window.addEventListener("resize", syncMax);
    return () => {
      active = false;
      window.removeEventListener("resize", syncMax);
    };
  }, []);

  if (!isTauriRuntime()) return null;

  return (
    <div className="win-controls" aria-label="Window controls">
      <button
        type="button"
        className="win-btn"
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void desktop.minimizeWindow()}
      >
        <Minus size={14} strokeWidth={1.7} />
      </button>
      <button
        type="button"
        className="win-btn"
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() =>
          void desktop.toggleMaximizeWindow().then(() =>
            desktop.isWindowMaximized().then(setMaximized),
          )
        }
      >
        {maximized ? <Copy size={11} strokeWidth={1.7} /> : <Square size={11} strokeWidth={1.7} />}
      </button>
      <button
        type="button"
        className="win-btn win-btn-close"
        aria-label="Close"
        title="Close"
        onClick={() => void desktop.closeWindow()}
      >
        <X size={14} strokeWidth={1.7} />
      </button>
    </div>
  );
}

/** Minimal frameless drag strip + controls for pre-auth screens (Onboarding / Login). */
export function DesktopTitlebarOverlay() {
  if (!isTauriRuntime()) return null;
  return (
    <div className="desktop-auth-titlebar" data-tauri-drag-region>
      <div className="desktop-auth-titlebar-drag" data-tauri-drag-region>
        <span className="brand-dot" style={{ width: 8, height: 8 }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-muted)" }}>Cadence</span>
      </div>
      <WindowControls />
    </div>
  );
}
