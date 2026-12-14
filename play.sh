#!/usr/bin/env bash
# Starts the Swing Golf server and opens the host page on this laptop.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8443}"
URL="https://localhost:${PORT}/"

if [ ! -d node_modules/ws ]; then
  npm install || exit 1
fi

PORT="$PORT" node server/server.js &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null' EXIT INT TERM

# Wait up to 10 s for the port, then open the browser.
for _ in $(seq 1 50); do
  if (exec 3<>"/dev/tcp/127.0.0.1/${PORT}") 2>/dev/null; then
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Server stopped during start." >&2
    exit 1
  fi
  sleep 0.2
done

echo "Host page: ${URL}"
echo "The certificate is self-signed. Accept the browser warning once."
if [ "${NO_OPEN:-0}" != "1" ]; then
  xdg-open "$URL" >/dev/null 2>&1 || echo "Open ${URL} in Firefox or Chrome."
fi
wait "$SERVER_PID"
