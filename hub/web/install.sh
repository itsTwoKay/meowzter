#!/bin/sh
# Meowzter home server for Linux (a Raspberry Pi, an old laptop, a mini PC) and macOS.
#   curl -fsSL __HUB__/install.sh | sh -s -- CODE [MUSIC_FOLDER]
# CODE comes from __HUB__/account → Home server. Puts Meowzter in ~/.local/share/meowzter, signs it in,
# and starts it with the computer. Run it again to update; `cdshelf --uninstall-service` stops it.
set -eu
CODE="${1:-}"
MUSIC="${2:-$HOME/Music}"
REPO="__REPO__"
HUB="__HUB__"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64|Linux-amd64) ASSET=cdshelf-linux-x64.zip ;;
  Linux-aarch64|Linux-arm64) ASSET=cdshelf-linux-arm64.zip ;;
  Darwin-arm64) ASSET=cdshelf-macos-arm64.zip ;;
  *) echo "Meowzter has no build for $(uname -s) $(uname -m) yet."; exit 1 ;;
esac
DIR="$HOME/.local/share/meowzter"
mkdir -p "$DIR" "$MUSIC"
echo "Downloading Meowzter ($ASSET)…"
TMP="$(mktemp -d)"
curl -fL --progress-bar "https://github.com/$REPO/releases/latest/download/$ASSET" -o "$TMP/m.zip"
if command -v unzip >/dev/null 2>&1; then unzip -oq "$TMP/m.zip" -d "$TMP/x"
else python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$TMP/m.zip" "$TMP/x"; fi
# the server only: the desktop window isn't needed (or wanted) on a machine with no screen
cp "$TMP/x/cdshelf" "$DIR/cdshelf.new" && chmod 755 "$DIR/cdshelf.new" && mv -f "$DIR/cdshelf.new" "$DIR/cdshelf"
rm -rf "$TMP"
command -v ffmpeg >/dev/null 2>&1 || echo "Tip: install ffmpeg for album downloads and conversions (sudo apt install ffmpeg)."
if [ -n "$CODE" ]; then
  "$DIR/cdshelf" --server "$MUSIC" --hub "$HUB" --link "$CODE" --install-service
else
  "$DIR/cdshelf" --server "$MUSIC" --hub "$HUB" --install-service
  echo "Not signed in yet: get a code at $HUB/account → Home server, then run:"
  echo "  $DIR/cdshelf --server --link CODE --install-service"
fi
echo "Done. Your music folder is $MUSIC (add more in Settings from the website)."
