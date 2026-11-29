#!/bin/bash
# Moves the Hub to a new address (a domain you bought), keeping the old one working too, so apps that
# signed in at the old address carry on:   sudo bash domain.sh new.example.com [old.duckdns.org]
set -euo pipefail
NEW="${1:?Usage: sudo bash domain.sh new.domain [old.domain]}"; OLD="${2:-}"
SITES="$NEW"; [ -n "$OLD" ] && [ "$OLD" != "$NEW" ] && SITES="$NEW, $OLD"
cat > /etc/caddy/Caddyfile <<CADDY
# Caddy gets and renews the HTTPS certificates by itself.
$SITES {
	encode gzip
	reverse_proxy 127.0.0.1:8080
}
CADDY
sed -i "s#^HUB_PUBLIC_URL=.*#HUB_PUBLIC_URL=https://$NEW#" /etc/meowzter-hub.env
systemctl restart meowzter-hub && systemctl reload caddy && echo "Moved to $NEW."
