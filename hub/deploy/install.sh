#!/bin/bash
# Sets up Meowzter Hub on a fresh Ubuntu 24.04 (or Debian 13) server. Run as root, from the folder
# with the meowzter-hub binary:   sudo bash install.sh hub.example.com
set -euo pipefail
DOMAIN="${1:?Usage: sudo bash install.sh your.domain [github-owner/repo]}"
REPO="${2:-}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/meowzter-hub"; [ -f "$BIN" ] || BIN="$HERE/../meowzter-hub"
[ -f "$BIN" ] || { echo "Put the meowzter-hub binary next to this script first."; exit 1; }

echo "== packages"
export DEBIAN_FRONTEND=noninteractive
# (a new server may still be updating itself: wait for it rather than fail)
apt-get -o DPkg::Lock::Timeout=600 update -q
apt-get -o DPkg::Lock::Timeout=600 install -y -q caddy ufw sqlite3 >/dev/null

echo "== the Hub"
id meowzter >/dev/null 2>&1 || useradd --system --home /var/lib/meowzter-hub --shell /usr/sbin/nologin meowzter
install -d -o meowzter -g meowzter -m 750 /var/lib/meowzter-hub
install -D -m 755 "$BIN" /opt/meowzter-hub/meowzter-hub
if [ ! -f /etc/meowzter-hub.env ]; then
  cat > /etc/meowzter-hub.env <<ENV
HUB_ADDR=127.0.0.1:8080
HUB_DATA=/var/lib/meowzter-hub
HUB_PUBLIC_URL=https://$DOMAIN
HUB_TRUST_PROXY=1
# The GitHub repository whose newest release the home page offers (owner/repo)
HUB_GITHUB_REPO=$REPO
# Or one download link instead (leave both empty to hide the download)
HUB_DOWNLOAD_URL=
# Email for password resets (optional). Without these, reset links are written to the log:
#   journalctl -u meowzter-hub
RESEND_API_KEY=
HUB_MAIL_FROM=
ENV
  chmod 640 /etc/meowzter-hub.env; chgrp meowzter /etc/meowzter-hub.env
fi
install -m 644 "$HERE/meowzter-hub.service" /etc/systemd/system/meowzter-hub.service
# (v36) and keeps itself up to date from the GitHub releases
if [ -f "$HERE/autoupdate.sh" ]; then
  install -m 755 "$HERE/autoupdate.sh" /opt/meowzter-hub/autoupdate.sh
  install -m 644 "$HERE/meowzter-hub-update.service" /etc/systemd/system/meowzter-hub-update.service
  install -m 644 "$HERE/meowzter-hub-update.timer" /etc/systemd/system/meowzter-hub-update.timer
fi

echo "== HTTPS (Caddy)"
sed "s/{\$HUB_DOMAIN}/$DOMAIN/" "$HERE/Caddyfile" > /etc/caddy/Caddyfile

echo "== firewall"
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null

echo "== backups (the whole Hub is one file; a copy is kept each night for a week)"
cat > /etc/cron.daily/meowzter-hub-backup <<'CRON'
#!/bin/sh
d=/var/lib/meowzter-hub/backups; mkdir -p $d
sqlite3 /var/lib/meowzter-hub/hub.sqlite ".backup '$d/hub-$(date +%a).sqlite'"
chown -R meowzter:meowzter $d
CRON
chmod 755 /etc/cron.daily/meowzter-hub-backup

systemctl daemon-reload
systemctl enable --now meowzter-hub
[ -f /etc/systemd/system/meowzter-hub-update.timer ] && systemctl enable --now meowzter-hub-update.timer >/dev/null 2>&1 || true
systemctl restart caddy
sleep 2
curl -fsS http://127.0.0.1:8080/api/health >/dev/null && echo "Meowzter Hub is running: https://$DOMAIN" || { echo "It didn't start — see: journalctl -u meowzter-hub"; exit 1; }
