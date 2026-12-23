import { AlertCircle, CloudOff, RefreshCw } from "lucide-react";
import type { SyncStatusSnapshot } from "../desktop/bridge";

interface SyncStatusPillProps {
  status: SyncStatusSnapshot;
  onClick: () => void;
}

export function SyncStatusPill({ status, onClick }: SyncStatusPillProps) {
  if (status.online && !status.syncing && status.pending === 0 && status.failed === 0 && !status.auth_required) {
    return null;
  }

  let label = "Synced";
  let color = "var(--text-muted)";
  let icon = <RefreshCw size={12} />;

  if (status.auth_required) {
    label = "Sign in to sync";
    color = "#D99A3B";
    icon = <AlertCircle size={12} />;
  } else if (status.failed > 0) {
    label = `${status.failed} sync issue${status.failed === 1 ? "" : "s"}`;
    color = "var(--danger)";
    icon = <AlertCircle size={12} />;
  } else if (!status.online) {
    label = status.pending > 0 ? `Offline · ${status.pending} queued` : "Offline";
    color = "#D99A3B";
    icon = <CloudOff size={12} />;
  } else if (status.syncing) {
    label = `Syncing ${status.pending > 0 ? status.pending : ""}…`;
    color = "var(--accent-primary)";
    icon = <RefreshCw size={12} className="spin-icon" />;
  } else if (status.pending > 0) {
    label = `${status.pending} queued`;
    color = "var(--accent-primary)";
    icon = <RefreshCw size={12} />;
  }

  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={onClick}
      title="Open Sync Queue & Server Settings"
      style={{
        height: 26,
        padding: "0 8px",
        fontSize: 11,
        fontWeight: 500,
        color,
        border: `1px solid ${color}`,
        borderRadius: 999,
        gap: 5,
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
