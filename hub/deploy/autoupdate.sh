#!/bin/bash
# Meowzter Hub keeps itself up to date: every hour (meowzter-hub-update.timer) this fetches the newest
# Hub from the GitHub releases and, if it's a newer version than the one running, puts it in place and
# restarts it. HUB_AUTO_UPDATE=0 in /etc/meowzter-hub.env turns it off.
set -uo pipefail
[ -f /etc/meowzter-hub.env ] && . /etc/meowzter-hub.env
[ "${HUB_AUTO_UPDATE:-1}" = "0" ] && exit 0
REPO="${HUB_GITHUB_REPO:-itsTwoKay/meowzter}"; [ "$REPO" = "none" ] && exit 0
BIN=/opt/meowzter-hub/meowzter-hub
TMP=$(mktemp /tmp/meowzter-hub.XXXXXX); trap 'rm -f "$TMP"' EXIT
curl -fsSL --max-time 300 -o "$TMP" "https://github.com/$REPO/releases/latest/download/meowzter-hub-linux-x64" || exit 0
chmod 755 "$TMP"
NEW=$("$TMP" --version 2>/dev/null | awk '{print $NF}') || exit 0
OLD=$("$BIN" --version 2>/dev/null | awk '{print $NF}'); OLD=${OLD:-0}
[ -n "$NEW" ] || exit 0
# only forwards: a newer release replaces an older Hub, never the other way round
if [ "$NEW" != "$OLD" ] && [ "$(printf '%s\n%s\n' "$OLD" "$NEW" | sort -V | tail -n1)" = "$NEW" ]; then
  install -m 755 "$TMP" "$BIN" && systemctl restart meowzter-hub && logger -t meowzter-hub "updated $OLD -> $NEW from $REPO"
fi
