import { useEffect, useState } from "react";
import { AlertTriangle, Download, FolderArchive, X } from "lucide-react";
import {
  desktop,
  formatBytes,
  openFileDialog,
  type BackendPackManifest,
  type BackendPackTarget,
} from "../desktop/bridge";

interface LocalBackendConfirmModalProps {
  onInstalled: () => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

export function LocalBackendConfirmModal({
  onInstalled,
  onClose,
  notify,
}: LocalBackendConfirmModalProps) {
  const [manifest, setManifest] = useState<[BackendPackManifest, BackendPackTarget] | null>(null);
  const [manifestErr, setManifestErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void desktop
      .fetchBackendPackInfo()
      .then((res) => setManifest(res))
      .catch((err) => setManifestErr(err instanceof Error ? err.message : "Manifest unavailable"));
  }, []);

  async function handleDownload() {
    setBusy(true);
    setManifestErr(null);
    try {
      await desktop.installBackendPack();
      notify("Local backend pack installed");
      onInstalled();
    } catch (err) {
      setManifestErr(err instanceof Error ? err.message : "Download failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleImportArchive() {
    const picked = await openFileDialog([
      { name: "Cadence Backend Pack", extensions: ["zip", "gz", "tgz"] },
    ]);
    if (!picked) return;
    setBusy(true);
    setManifestErr(null);
    try {
      await desktop.importBackendPackArchive(picked);
      notify("Local backend pack imported");
      onInstalled();
    } catch (err) {
      setManifestErr(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={16} color="#D99A3B" />
            <h3 style={{ margin: 0 }}>Enable Standalone Local Backend?</h3>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
          <p style={{ margin: 0, color: "var(--text-muted)", lineHeight: 1.45 }}>
            Cadence runs <strong>client-only by default</strong> to keep memory low (~50–120 MB). Installing
            the optional Local Backend pack adds Radicale, Vikunja, and the Cadence API locally so you can
            run completely without a server or Docker.
          </p>

          <div
            style={{
              background: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 8,
              padding: 12,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div>
              <strong>Download size:</strong>{" "}
              {manifest ? formatBytes(manifest[1].download_bytes) : "~55–90 MB (checked on release)"}
            </div>
            <div>
              <strong>Disk space (unpacked):</strong>{" "}
              {manifest ? formatBytes(manifest[1].unpacked_bytes) : "~150–250 MB"}
            </div>
            <div>
              <strong>Memory impact:</strong> +~110–150 MiB RAM <em>only while Local Mode is running</em>
            </div>
            <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
              Switching back to a Remote profile (or clicking Stop) fully terminates local processes and
              reclaims memory. You can remove this pack anytime in Settings.
            </div>
          </div>

          {manifestErr && <div className="error-text">{manifestErr}</div>}
        </div>

        <div className="modal-footer" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void handleImportArchive()}>
            <FolderArchive size={14} />
            Import Archive…
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !manifest}
              onClick={() => void handleDownload()}
            >
              <Download size={14} />
              {busy ? "Installing…" : "Download & Enable"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
