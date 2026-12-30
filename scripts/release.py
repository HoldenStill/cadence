"""Bump Cadence versions independently per release type (or synced for all), commit, tag, and push.

Release policy (Desktop stays GitHub Latest):
    docker-vX.Y.Z   Docker image only (ghcr.io/holdenstill/cadence:{X.Y.Z,latest}) — no GitHub Release.
    desktop-vX.Y.Z  Desktop installers + backend packs — publishes vX.Y.Z and marks GitHub Latest.
    ios-vX.Y.Z      Independent iOS unsigned .ipa — creates ios-vX.Y.Z (--prerelease --latest=false)
                    and updates the permanent `ios-feed` branch for SideStore / AltStore.
    vX.Y.Z          Synced full release — bumps all manifests and builds Docker + Desktop (Latest) + iOS.

Usage:
    python scripts/release.py 0.1.8 --only docker    # tag docker-v0.1.8 (bumps frontend only if changed)
    python scripts/release.py 0.1.8 --only desktop   # bump desktop + core + frontend, tag desktop-v0.1.8
    python scripts/release.py 0.1.1 --only ios       # bump ONLY ios/ manifests, tag ios-v0.1.1
    python scripts/release.py 0.1.8                  # bump all manifests, tag v0.1.8 (Docker + Desktop + iOS)
    python scripts/release.py 0.1.8 --dry-run
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SHARED_JSON_MANIFESTS = [
    ROOT / "frontend" / "package.json",
    ROOT / "desktop" / "package.json",
    ROOT / "desktop" / "src-tauri" / "tauri.conf.json",
]

DESKTOP_CARGO_TOMLS = [
    ROOT / "crates" / "cadence-core" / "Cargo.toml",
    ROOT / "desktop" / "src-tauri" / "Cargo.toml",
]

IOS_JSON_MANIFESTS = [
    ROOT / "ios" / "package.json",
    ROOT / "ios" / "src-tauri" / "tauri.conf.json",
]

IOS_CARGO_TOMLS = [
    ROOT / "ios" / "src-tauri" / "Cargo.toml",
]

SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


def bump_json(path: Path, version: str, dry_run: bool) -> str:
    data = json.loads(path.read_text(encoding="utf-8"))
    old = data.get("version", "?")
    if not dry_run:
        data["version"] = version
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return old


def bump_cargo_toml(path: Path, version: str, dry_run: bool) -> str:
    text = path.read_text(encoding="utf-8")
    match = re.search(r'(?m)^version = "([^"]+)"$', text)
    if not match:
        raise RuntimeError(f"Could not find version in {path}")
    old = match.group(1)
    if not dry_run:
        updated = re.sub(r'(?m)^version = "[^"]+"$', f'version = "{version}"', text, count=1)
        path.write_text(updated, encoding="utf-8")
    return old


def run(cmd: list[str], dry_run: bool) -> None:
    print(f"  $ {' '.join(cmd)}")
    if not dry_run:
        subprocess.run(cmd, cwd=ROOT, check=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cut a new Cadence release (Docker / Desktop / iOS)")
    parser.add_argument("version", help="New semver version without leading 'v' (e.g. 0.1.8)")
    parser.add_argument(
        "--only",
        choices=["all", "docker", "desktop", "ios"],
        default="all",
        help="Which CI target(s) to trigger: all (default), docker, desktop, or ios",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print actions without modifying files or git")
    parser.add_argument("--no-push", action="store_true", help="Commit and tag locally without pushing")
    args = parser.parse_args(argv)

    version = (
        args.version.removeprefix("docker-v")
        .removeprefix("desktop-v")
        .removeprefix("ios-v")
        .lstrip("v")
    )
    if not SEMVER_RE.match(version):
        print(f"Invalid version '{args.version}'. Expected semver like 0.1.8.", file=sys.stderr)
        return 1

    tag_prefix = "" if args.only == "all" else f"{args.only}-"
    tag = f"{tag_prefix}v{version}"
    print(f"Preparing {args.only} release {tag}{' (dry-run)' if args.dry_run else ''}:")

    json_targets = (
        IOS_JSON_MANIFESTS
        if args.only == "ios"
        else [ROOT / "frontend" / "package.json"]
        if args.only == "docker"
        else [*SHARED_JSON_MANIFESTS, *IOS_JSON_MANIFESTS]
        if args.only == "all"
        else SHARED_JSON_MANIFESTS
    )
    cargo_targets = (
        IOS_CARGO_TOMLS
        if args.only == "ios"
        else []
        if args.only == "docker"
        else [*DESKTOP_CARGO_TOMLS, *IOS_CARGO_TOMLS]
        if args.only == "all"
        else DESKTOP_CARGO_TOMLS
    )

    for manifest in json_targets:
        old = bump_json(manifest, version, args.dry_run)
        print(f"  {manifest.relative_to(ROOT)}: {old} -> {version}")

    for cargo in cargo_targets:
        old = bump_cargo_toml(cargo, version, args.dry_run)
        print(f"  {cargo.relative_to(ROOT)}: {old} -> {version}")

    files = [str(p.relative_to(ROOT)) for p in [*json_targets, *cargo_targets]]
    run(["git", "add", *files], args.dry_run)
    run(["git", "commit", "-m", f"chore(release): {tag}"], args.dry_run)
    run(["git", "tag", "-a", tag, "-m", f"Cadence {tag}"], args.dry_run)
    if not args.no_push:
        run(["git", "push", "origin", "main", tag], args.dry_run)
        labels = {
            "all": f"Docker (:latest + :{version}), Desktop v{version}, and iOS unsigned .ipa v{version}",
            "docker": f"Docker (:latest + :{version})",
            "desktop": f"Desktop v{version}",
            "ios": f"iOS unsigned .ipa ios-v{version} (pre-release, keeps Desktop Latest) + ios-feed JSON",
        }
        print(f"\nDone! GitHub Actions will now build {labels[args.only]}.")
    else:
        print(f"\nDone locally. Push with: git push origin main {tag}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
