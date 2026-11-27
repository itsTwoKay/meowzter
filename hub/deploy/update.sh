#!/bin/bash
# Puts a new meowzter-hub binary in place:   sudo bash update.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/meowzter-hub"; [ -f "$BIN" ] || BIN="$HERE/../meowzter-hub"
install -m 755 "$BIN" /opt/meowzter-hub/meowzter-hub
systemctl restart meowzter-hub && echo "Updated."
