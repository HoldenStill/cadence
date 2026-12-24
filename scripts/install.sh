#!/usr/bin/env sh
# Universal Linux installer for Cadence Desktop (no sudo / no systemd required).
# Works on Artix (dinit), Arch, Debian, Ubuntu, Fedora, etc.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/HoldenStill/cadence/main/scripts/install.sh | sh
#   CADENCE_VERSION=v0.1.6 sh install.sh
#
# Uninstall:
#   rm -f ~/.local/bin/cadence ~/.local/bin/cadence.AppImage \
#         ~/.local/share/applications/cadence.desktop \
#         ~/.local/share/icons/hicolor/scalable/apps/cadence.svg

set -eu

REPO="HoldenStill/cadence"
INSTALL_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
ICON_DEST="$ICON_DIR/cadence.svg"
APPIMAGE_DEST="$INSTALL_DIR/cadence.AppImage"
LAUNCHER_DEST="$INSTALL_DIR/cadence"
DESKTOP_DEST="$APP_DIR/cadence.desktop"

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)
    ARCH_PATTERN="amd64|x86_64"
    ;;
  aarch64|arm64)
    ARCH_PATTERN="aarch64|arm64"
    ;;
  *)
    echo "Error: Unsupported architecture '$ARCH'." >&2
    exit 1
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required." >&2
  exit 1
fi

echo "Fetching release metadata for $REPO..."
if [ -n "${CADENCE_VERSION:-}" ]; then
  API_URL="https://api.github.com/repos/$REPO/releases/tags/${CADENCE_VERSION}"
else
  API_URL="https://api.github.com/repos/$REPO/releases/latest"
fi

RELEASE_JSON="$(curl -fsSL "$API_URL")"
APPIMAGE_URL="$(
  printf '%s' "$RELEASE_JSON" \
    | grep -Eo '"browser_download_url": *"[^"]+\.AppImage"' \
    | sed -E 's/.*"([^"]+)"/\1/' \
    | grep -E "($ARCH_PATTERN)" \
    | head -n 1 || true
)"

if [ -z "$APPIMAGE_URL" ]; then
  echo "Error: Could not find a Linux AppImage asset for $ARCH at $API_URL." >&2
  exit 1
fi

TAG_NAME="$(
  printf '%s' "$RELEASE_JSON" \
    | grep -Eo '"tag_name": *"[^"]+"' \
    | head -n 1 \
    | sed -E 's/.*"([^"]+)"/\1/'
)"

mkdir -p "$INSTALL_DIR" "$APP_DIR" "$ICON_DIR"

echo "Downloading Cadence ${TAG_NAME:-latest}..."
curl -fL --progress-bar "$APPIMAGE_URL" -o "$APPIMAGE_DEST.tmp"
chmod +x "$APPIMAGE_DEST.tmp"
mv "$APPIMAGE_DEST.tmp" "$APPIMAGE_DEST"

# Create a wrapper that works even if libfuse2 is not installed
cat > "$LAUNCHER_DEST" <<'EOF'
#!/usr/bin/env sh
APPIMAGE="${XDG_BIN_HOME:-$HOME/.local/bin}/cadence.AppImage"
if [ ! -e /dev/fuse ] || ! command -v fusermount >/dev/null 2>&1; then
  exec "$APPIMAGE" --appimage-extract-and-run "$@"
fi
exec "$APPIMAGE" "$@"
EOF
chmod +x "$LAUNCHER_DEST"

# Download SVG icon for app menus
curl -fsSL "https://raw.githubusercontent.com/$REPO/main/frontend/public/favicon.svg" -o "$ICON_DEST" || true

# Write freedesktop .desktop entry
cat > "$DESKTOP_DEST" <<EOF
[Desktop Entry]
Type=Application
Name=Cadence
Comment=Unified calendar, task manager, and planner
Exec=$LAUNCHER_DEST
Icon=cadence
Terminal=false
Categories=Office;Calendar;Utility;
StartupWMClass=cadence-desktop
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo ""
echo "Installed Cadence ${TAG_NAME:-latest} to $LAUNCHER_DEST"
echo "Desktop entry written to $DESKTOP_DEST"
case ":${PATH:-}:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo "Note: $INSTALL_DIR is not in your PATH. Add this to your shell rc:"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac
echo ""
echo "Artix/Arch runtime tip (if the window doesn't open):"
echo "  sudo pacman -S --needed webkit2gtk-4.1 libayatana-appindicator libsecret"
