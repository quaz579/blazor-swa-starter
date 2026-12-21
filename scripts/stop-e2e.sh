#!/usr/bin/env bash
# Stops only the processes scripts/start-e2e.sh recorded as its own. Safe to
# run when nothing is running.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
port_override_swa="${SWA_PORT-}"
port_override_web="${WEB_PORT-}"
port_override_api="${API_PORT-}"
port_override_azurite_blob="${AZURITE_BLOB_PORT-}"
port_override_azurite_queue="${AZURITE_QUEUE_PORT-}"
port_override_azurite_table="${AZURITE_TABLE_PORT-}"
# shellcheck source=./ports.env
source "$SCRIPT_DIR/ports.env"
SWA_PORT="${port_override_swa:-$SWA_PORT}"
WEB_PORT="${port_override_web:-$WEB_PORT}"
API_PORT="${port_override_api:-$API_PORT}"
AZURITE_BLOB_PORT="${port_override_azurite_blob:-$AZURITE_BLOB_PORT}"
AZURITE_QUEUE_PORT="${port_override_azurite_queue:-$AZURITE_QUEUE_PORT}"
AZURITE_TABLE_PORT="${port_override_azurite_table:-$AZURITE_TABLE_PORT}"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PIDS_FILE="$REPO_ROOT/.azurite/run/e2e.pids"

echo "Stopping E2E test environment..."

if [ ! -f "$PIDS_FILE" ]; then
  echo "No e2e.pids file found, nothing to stop"
  exit 0
fi

listener_pids() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true
}

OWN_PGID="$(ps -o pgid= -p $$ | tr -d ' ')"

group_alive() {
  [ "$1" != "$OWN_PGID" ] && kill -0 -- "-$1" 2>/dev/null
}

kill_tree() {
  if [ "$1" != "$OWN_PGID" ]; then
    kill "-$2" -- "-$1" 2>/dev/null || true
  fi
  kill "-$2" "$1" 2>/dev/null || true
}

while IFS=: read -r name pid port; do
  [ -z "${pid:-}" ] && continue
  if ! [[ "$pid" =~ ^[0-9]+$ ]] || [ "${#pid}" -gt 9 ] || [ "$pid" -le 1 ]; then
    echo "Skipping invalid pid entry: $name:$pid"
    continue
  fi
  if kill -0 "$pid" 2>/dev/null || group_alive "$pid"; then
    kill_tree "$pid" TERM
    for _ in 1 2 3 4 5; do
      kill -0 "$pid" 2>/dev/null || group_alive "$pid" || break
      sleep 1
    done
    if kill -0 "$pid" 2>/dev/null || group_alive "$pid"; then
      kill_tree "$pid" KILL
    fi
    echo "Stopped $name (pid $pid)"
  else
    echo "$name (pid $pid) was not running"
  fi

  # The SWA CLI and the Functions isolated-worker host each fork a child
  # (node / dotnet) that actually holds the listening socket, and that child
  # outlives the parent PID we just killed. Because $port is a port this
  # script itself started a service on, any listener still bound there now
  # is our own leaked child — killing it is targeted, not a blanket
  # process-name kill.
  if [ -n "${port:-}" ]; then
    while IFS= read -r leaked_pid; do
      [ -z "$leaked_pid" ] && continue
      kill -9 "$leaked_pid" 2>/dev/null || true
      echo "Killed leaked child of $name still listening on port $port (pid $leaked_pid)"
    done <<< "$(listener_pids "$port")"
  fi
done < "$PIDS_FILE"

rm -f "$PIDS_FILE"
echo "Done"
