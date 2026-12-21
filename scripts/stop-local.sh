#!/usr/bin/env bash
# Stops only the processes scripts/start-local.sh recorded as its own. Safe to
# run when nothing is running.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PIDS_FILE="$REPO_ROOT/.azurite/run/local.pids"
OWN_PGID="$(ps -o pgid= -p $$ | tr -d ' ')"

echo "Stopping local dev environment..."

if [ ! -f "$PIDS_FILE" ]; then
  echo "No local.pids file found, nothing to stop"
  exit 0
fi

group_alive() {
  [ "$1" != "$OWN_PGID" ] && kill -0 -- "-$1" 2>/dev/null
}

kill_tree() {
  if [ "$1" != "$OWN_PGID" ]; then
    kill "-$2" -- "-$1" 2>/dev/null || true
  fi
  kill "-$2" "$1" 2>/dev/null || true
}

while IFS=: read -r name pid _port; do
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
done < "$PIDS_FILE"

rm -f "$PIDS_FILE"
echo "Done"
