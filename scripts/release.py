"""Bump Cadence versions across all manifests, commit, tag, and push a release.

Usage:
    python scripts/release.py 0.1.4                  # bump, commit, tag v0.1.4 (Docker + Desktop), and push
    python scripts/release.py 0.1.4 --only docker    # tag docker-v0.1.4 (Docker image only)
    python scripts/release.py 0.1.4 --only desktop   # tag desktop-v0.1.4 (Desktop release only)
    python scripts/release.py 0.1.4 --dry-run
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

JSON_MANIFESTS = [
    ROOT / "frontend" / "package.json",
    ROOT / "desktop" / "package.json",
    ROOT / "desktop" / "src-tauri" / "tauri.conf.json",
]

CARGO_TOML = ROOT / "desktop" / "src-tauri" / "Cargo.toml"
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
    parser = argparse.ArgumentParser(description="Cut a new Cadence release (Docker + Desktop)")
    parser.add_argument("version", help="New semver version without leading 'v' (e.g. 0.1.4)")
    parser.add_argument(
        "--only",
        choices=["all", "docker", "desktop"],
        default="all",
        help="Which CI target(s) to trigger: all (default), docker, or desktop",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print actions without modifying files or git")
    parser.add_argument("--no-push", action="store_true", help="Commit and tag locally without pushing")
    args = parser.parse_args(argv)

    version = args.version.removeprefix("docker-v").removeprefix("desktop-v").lstrip("v")
    if not SEMVER_RE.match(version):
        print(f"Invalid version '{args.version}'. Expected semver like 0.1.4.", file=sys.stderr)
        return 1

    tag_prefix = "" if args.only == "all" else f"{args.only}-"
    tag = f"{tag_prefix}v{version}"
    print(f"Preparing {args.only} release {tag}{' (dry-run)' if args.dry_run else ''}:")

    for manifest in JSON_MANIFESTS:
        old = bump_json(manifest, version, args.dry_run)
        print(f"  {manifest.relative_to(ROOT)}: {old} -> {version}")

    old_cargo = bump_cargo_toml(CARGO_TOML, version, args.dry_run)
    print(f"  {CARGO_TOML.relative_to(ROOT)}: {old_cargo} -> {version}")

    files = [str(p.relative_to(ROOT)) for p in [*JSON_MANIFESTS, CARGO_TOML]]
    run(["git", "add", *files], args.dry_run)
    run(["git", "commit", "-m", f"chore(release): {tag}"], args.dry_run)
    run(["git", "tag", "-a", tag, "-m", f"Cadence {tag}"], args.dry_run)
    if not args.no_push:
        run(["git", "push", "origin", "main", tag], args.dry_run)
        target_label = (
            f"Docker (:latest + :{version}) and Desktop v{version}"
            if args.only == "all"
            else f"Docker (:latest + :{version})"
            if args.only == "docker"
            else f"Desktop v{version}"
        )
        print(f"\nDone! GitHub Actions will now build {target_label}.")
    else:
        print(f"\nDone locally. Push with: git push origin main {tag}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
