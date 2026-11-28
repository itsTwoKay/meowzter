#!/bin/bash
# Puts a new meowzter-hub binary in place:   sudo bash update.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/meowzter-hub"; [ -f "$BIN" ] || BIN="$HERE/../meowzter-hub"
install -m 755 "$BIN" /opt/meowzter-hub/meowzter-hub
# (v33) the GitHub repository the download page offers, when given: sudo bash update.sh owner/repo
if [ -n "${1:-}" ] && [ -f /etc/meowzter-hub.env ]; then
  if grep -q '^HUB_GITHUB_REPO=' /etc/meowzter-hub.env; then sed -i "s#^HUB_GITHUB_REPO=.*#HUB_GITHUB_REPO=$1#" /etc/meowzter-hub.env; else echo "HUB_GITHUB_REPO=$1" >> /etc/meowzter-hub.env; fi
fi
systemctl restart meowzter-hub && echo "Updated."
