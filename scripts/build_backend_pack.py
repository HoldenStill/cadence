"""Build an optional, versioned Cadence Desktop Local Backend pack.

Packages:
  1. Official pinned Vikunja native binary for the target OS/arch
  2. PyInstaller --onedir bundle of ``cadence-server`` (FastAPI + Radicale + bootstrap)

Outputs:
  dist-packs/cadence-backend-pack-v<version>-<target>.(zip|tar.gz)
  dist-packs/cadence-backend-pack-v<version>-<target>.json   (manifest target fragment)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path

VIKUNJA_VERSION = "2.9.1"
VIKUNJA_BASE = f"https://github.com/go-vikunja/vikunja/releases/download/v{VIKUNJA_VERSION}"

TARGET_TO_VIKUNJA = {
    "windows-amd64": f"{VIKUNJA_BASE}/vikunja-v{VIKUNJA_VERSION}-windows-4.0-amd64.exe-full.zip",
    "linux-amd64": f"{VIKUNJA_BASE}/vikunja-v{VIKUNJA_VERSION}-linux-amd64-full.zip",
    "linux-arm64": f"{VIKUNJA_BASE}/vikunja-v{VIKUNJA_VERSION}-linux-arm64-full.zip",
    "darwin-amd64": f"{VIKUNJA_BASE}/vikunja-v{VIKUNJA_VERSION}-darwin-10.15-amd64-full.zip",
    "darwin-arm64": f"{VIKUNJA_BASE}/vikunja-v{VIKUNJA_VERSION}-darwin-10.15-arm64-full.zip",
}


def detect_target() -> str:
    sys_name = platform.system().lower()
    mach = platform.machine().lower()
    if sys_name.startswith("win"):
        return "windows-amd64"
    if sys_name == "darwin":
        return "darwin-arm64" if mach in ("arm64", "aarch64") else "darwin-amd64"
    return "linux-arm64" if mach in ("arm64", "aarch64") else "linux-amd64"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def dir_size(path: Path) -> int:
    total = 0
    for p in path.rglob("*"):
        if p.is_file():
            total += p.stat().st_size
    return total


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", default="0.1.0")
    parser.add_argument("--target", default=detect_target())
    parser.add_argument("--repo", default="holdenstill/cadence")
    parser.add_argument("--out-dir", default="dist-packs")
    args = parser.parse_args()

    if args.target not in TARGET_TO_VIKUNJA:
        raise SystemExit(f"Unsupported target: {args.target}")

    root = Path(__file__).resolve().parents[1]
    out_dir = root / args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    stage = out_dir / f"stage-{args.target}"
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)

    is_win = args.target.startswith("windows")
    vik_name = "vikunja.exe" if is_win else "vikunja"
    vik_dest = stage / vik_name
    vik_zip = out_dir / f"vikunja-{args.target}.zip"
    print(f"Downloading Vikunja v{VIKUNJA_VERSION} for {args.target}...")
    last_err: Exception | None = None
    for attempt in range(1, 4):
        try:
            urllib.request.urlretrieve(TARGET_TO_VIKUNJA[args.target], vik_zip)
            last_err = None
            break
        except Exception as exc:
            last_err = exc
            if attempt < 3:
                wait_s = attempt * 4
                print(f"  Download attempt {attempt} failed ({exc}); retrying in {wait_s}s...")
                time.sleep(wait_s)
    if last_err is not None:
        raise last_err
    with zipfile.ZipFile(vik_zip, "r") as zf:
        candidates = [
            n for n in zf.namelist()
            if Path(n).name.startswith("vikunja")
            and not n.endswith(("/", ".txt", ".md", ".license", ".LICENSE"))
            and (Path(n).name.endswith(".exe") if is_win else not Path(n).name.endswith(".exe"))
        ]
        if not candidates:
            raise SystemExit(f"Could not find vikunja binary in zip: {zf.namelist()}")
        with zf.open(candidates[0]) as src, vik_dest.open("wb") as dst:
            shutil.copyfileobj(src, dst)
    vik_zip.unlink(missing_ok=True)
    if not is_win:
        os.chmod(vik_dest, 0o755)

    # Build cadence-server --onedir bundle using PyInstaller
    print("Building cadence-server with PyInstaller...")
    runner = root / "backend" / "src" / "cadence" / "local_runner.py"
    dist_py = out_dir / f"pyi-{args.target}"
    work_py = out_dir / f"work-{args.target}"
    cmd = [
        "pyinstaller",
        "--noconfirm",
        "--onedir",
        "--name",
        "cadence-server",
        "--distpath",
        str(dist_py),
        "--workpath",
        str(work_py),
        "--specpath",
        str(work_py),
        "--paths",
        str(root / "backend" / "src"),
        "--hidden-import",
        "cadence.main",
        "--hidden-import",
        "radicale",
        str(runner),
    ]
    subprocess.run(cmd, check=True)
    shutil.copytree(dist_py / "cadence-server", stage / "cadence-server")

    unpacked_bytes = dir_size(stage)
    ext = "zip" if is_win else "tar.gz"
    filename = f"cadence-backend-pack-v{args.version}-{args.target}.{ext}"
    archive_path = out_dir / filename
    if archive_path.exists():
        archive_path.unlink()

    if is_win:
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for item in stage.rglob("*"):
                if item.is_file():
                    zf.write(item, item.relative_to(stage))
    else:
        with tarfile.open(archive_path, "w:gz") as tf:
            for item in stage.iterdir():
                tf.add(item, arcname=item.name)

    digest = sha256_file(archive_path)
    meta = {
        "target": args.target,
        "filename": filename,
        "url": f"https://github.com/{args.repo}/releases/download/v{args.version}/{filename}",
        "sha256": digest,
        "download_bytes": archive_path.stat().st_size,
        "unpacked_bytes": unpacked_bytes,
    }
    meta_path = out_dir / f"{filename}.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"Wrote {archive_path} ({meta['download_bytes']} bytes, sha256={digest[:12]}...)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
