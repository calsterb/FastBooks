#!/bin/sh
# Installs FastBooks as a service that starts at boot and restarts if it stops,
# and publishes it on your private Tailscale network. Run from anywhere: sh deploy/install-linux.sh
set -e
DIR=$(cd "$(dirname "$0")/.." && pwd)
USER_NAME=$(id -un)
PORT=${FASTBOOKS_PORT:-4785}

NODE=$(command -v node) || { echo "Node.js is not installed. See deploy/LINUX.md step 2."; exit 1; }
MAJOR=$("$NODE" -p "process.versions.node.split('.')[0]")
[ "$MAJOR" -ge 24 ] || { echo "FastBooks needs Node.js 24 or newer; this is $("$NODE" -v)."; exit 1; }
command -v tailscale >/dev/null || { echo "Tailscale is not installed. See deploy/LINUX.md step 4."; exit 1; }

# This laptop's private name, e.g. laptop.tail1234.ts.net
TS_NAME=$(tailscale status --json | "$NODE" -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log((JSON.parse(s).Self.DNSName||'').replace(/\.$/,'')))")
[ -n "$TS_NAME" ] || { echo "Tailscale is not signed in. Run: sudo tailscale up"; exit 1; }

for b in google-chrome-stable google-chrome chromium chromium-browser microsoft-edge-stable; do
  command -v "$b" >/dev/null && BROWSER_OK=1 && break
done
[ -n "$BROWSER_OK" ] || echo "Note: no Chrome or Chromium found, so 'Download PDF' will not work until one is installed (deploy/LINUX.md step 3)."

echo "Installing the FastBooks service for user $USER_NAME from $DIR"
sudo tee /etc/systemd/system/fastbooks.service >/dev/null <<EOF
[Unit]
Description=FastBooks
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
WorkingDirectory=$DIR
Environment=FASTBOOKS_NO_OPEN=1
Environment=FASTBOOKS_PORT=$PORT
Environment=FASTBOOKS_HOSTS=$TS_NAME
ExecStart=$NODE --disable-warning=ExperimentalWarning src/main.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable fastbooks >/dev/null
sudo systemctl restart fastbooks
sleep 2
systemctl is-active --quiet fastbooks || { echo "FastBooks did not start. See: journalctl -u fastbooks -n 50"; exit 1; }

# Private HTTPS address, reachable only from your own Tailscale devices.
sudo tailscale serve --bg "$PORT"

echo
echo "FastBooks is running. Open it from any of your Tailscale devices at:"
echo "  https://$TS_NAME/"
