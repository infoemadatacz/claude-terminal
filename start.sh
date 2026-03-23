#!/usr/bin/env bash
set -euo pipefail

PROJ="$(cd "$(dirname "$0")" && pwd)"

# Load .env if exists
if [[ -f "$PROJ/.env" ]]; then
  set -a
  source "$PROJ/.env"
  set +a
fi

TOKEN="${TELEGRAM_BOT_TOKEN:-}"
API_KEY="${ANTHROPIC_API_KEY:-}"

if [[ -z "$TOKEN" ]]; then
  echo "Missing TELEGRAM_BOT_TOKEN — set it in .env or export before running."
  exit 1
fi
if [[ -z "$API_KEY" ]]; then
  echo "Missing ANTHROPIC_API_KEY — set it in .env or export before running."
  exit 1
fi

echo "▶ Stopping old instances..."
screen -S claude-terminal -X quit >/dev/null 2>&1 || true
pkill -f "claude-terminal/scripts/bot.mjs" >/dev/null 2>&1 || true
sleep 1

echo "▶ Clearing lock files..."
rm -f "$PROJ/local_data/bot.lock"
mkdir -p "$PROJ/local_data"

echo "▶ Starting bot in screen session 'claude-terminal'..."
screen -dmS claude-terminal env \
  TELEGRAM_BOT_TOKEN="$TOKEN" \
  ANTHROPIC_API_KEY="$API_KEY" \
  GEMINI_API_KEY="${GEMINI_API_KEY:-}" \
  CLAUDE_MODEL="${CLAUDE_MODEL:-sonnet}" \
  /bin/zsh -lc "cd $PROJ && node scripts/bot.mjs >> local_data/bot.log 2>&1"

sleep 1

echo ""
echo "✓ Running screen sessions:"
screen -ls || true
echo ""
echo "✓ Last 20 lines of log:"
tail -n 20 "$PROJ/local_data/bot.log" 2>/dev/null || echo "(log empty)"
echo ""
echo "Live log:  tail -f $PROJ/local_data/bot.log"
echo "Stop:      screen -S claude-terminal -X quit"
