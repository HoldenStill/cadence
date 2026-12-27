"""Generate an AltStore + SideStore compatible source JSON feed for Cadence iOS.

Usage:
    python scripts/update_altstore_source.py \
        --repo HoldenStill/cadence \
        --tag ios-v0.1.0 \
        --version 0.1.0 \
        --ipa dist-ios/Cadence-unsigned.ipa \
        --output dist-ios/altstore-source.json
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def build_source(
    repo: str,
    tag: str,
    version: str,
    ipa_path: Path,
    min_os_version: str = "15.0",
    existing_path: Path | None = None,
    notes: str | None = None,
) -> dict:
    ipa_name = ipa_path.name
    size_bytes = ipa_path.stat().st_size if ipa_path.exists() else 0
    download_url = f"https://github.com/{repo}/releases/download/{tag}/{ipa_name}"
    icon_url = (
        f"https://raw.githubusercontent.com/{repo}/main/"
        "ios/src-tauri/icons/ios/AppIcon-512@2x.png"
    )
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    new_version_entry = {
        "version": version,
        "buildVersion": version,
        "date": now_iso,
        "localizedDescription": notes
        or (
            f"Cadence iOS {version} (unsigned .ipa for AltStore & SideStore). "
            "Includes native UIKit tab bar, edge-to-edge WKWebView, haptics, "
            "offline SQLite cache, and pre-scheduled local reminders."
        ),
        "downloadURL": download_url,
        "size": size_bytes,
        "minOSVersion": min_os_version,
    }

    versions = [new_version_entry]
    if existing_path and existing_path.exists():
        try:
            old = json.loads(existing_path.read_text(encoding="utf-8"))
            old_versions = old.get("apps", [{}])[0].get("versions", [])
            for item in old_versions:
                if item.get("version") != version:
                    versions.append(item)
        except (json.JSONDecodeError, IndexError, KeyError):
            pass

    return {
        "name": "Cadence",
        "identifier": "com.cadence.ios.source",
        "subtitle": "Self-hosted calendar, tasks & planner for iOS",
        "description": (
            "Official AltStore and SideStore source for Cadence iOS. "
            "Unsigned builds are signed locally with your own Apple ID."
        ),
        "iconURL": icon_url,
        "website": f"https://github.com/{repo}",
        "tintColor": "#5B8DEF",
        "apps": [
            {
                "name": "Cadence",
                "bundleIdentifier": "com.cadence.ios",
                "developerName": "Cadence",
                "subtitle": "Unified calendar, tasks & offline sync",
                "localizedDescription": (
                    "Connect to your self-hosted Cadence server over HTTPS, LAN, "
                    "or Tailscale with offline SQLite caching, write queue replay, "
                    "native UIKit tab bar, haptics, and local scheduled reminders."
                ),
                "iconURL": icon_url,
                "tintColor": "#5B8DEF",
                "category": "productivity",
                "size": size_bytes,
                "appPermissions": {
                    "entitlements": [],
                    "privacy": {
                        "NSLocalNetworkUsageDescription": (
                            "Cadence connects to self-hosted Cadence servers on "
                            "your local network or Tailscale."
                        )
                    },
                },
                "versions": versions[:10],
            }
        ],
        "news": [],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate AltStore / SideStore source JSON")
    parser.add_argument("--repo", required=True, help="GitHub owner/repo (e.g. HoldenStill/cadence)")
    parser.add_argument("--tag", required=True, help="Release tag hosting the IPA (e.g. ios-v0.1.0)")
    parser.add_argument("--version", required=True, help="App marketing version (e.g. 0.1.0)")
    parser.add_argument("--ipa", required=True, help="Path to built Cadence-unsigned.ipa")
    parser.add_argument("--output", required=True, help="Output path for altstore-source.json")
    parser.add_argument("--min-os", default="15.0", help="Minimum iOS version")
    parser.add_argument("--existing", default="", help="Optional previous altstore-source.json to preserve history")
    parser.add_argument("--notes", default="", help="Optional release notes for this version")
    args = parser.parse_args(argv)

    existing_path = Path(args.existing) if args.existing else None
    source = build_source(
        repo=args.repo,
        tag=args.tag,
        version=args.version,
        ipa_path=Path(args.ipa),
        min_os_version=args.min_os,
        existing_path=existing_path,
        notes=args.notes or None,
    )
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(source, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {out_path} ({len(source['apps'][0]['versions'])} version entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
