#!/usr/bin/env bash
# deploy.sh — pushne aktualizaci bota na server a restartuje pm2
set -euo pipefail

SERVER="root@89.167.80.25"
SSH_KEY="$HOME/.ssh/id_ed25519"
REMOTE_DIR="/opt/claude-terminal"

echo "▶ Sync kodu na server..."
rsync -az --exclude 'node_modules' --exclude 'local_data' --exclude '.env' \
  -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
  "$(dirname "$0")/" "$SERVER:$REMOTE_DIR/"

echo "▶ npm install na serveru..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$SERVER" "cd $REMOTE_DIR && npm install --silent"

echo "▶ Restart pm2 (claude-terminal + rc-bridge)..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$SERVER" \
  "pm2 restart claude-terminal --update-env; \
   pm2 describe rc-bridge >/dev/null 2>&1 && pm2 restart rc-bridge --update-env || pm2 start $REMOTE_DIR/scripts/rc-bridge.mjs --name rc-bridge --update-env; \
   pm2 save"

echo ""
echo "✓ Deploy hotov. Log:"
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$SERVER" "pm2 logs claude-terminal --lines 5 --nostream; pm2 logs rc-bridge --lines 3 --nostream"
