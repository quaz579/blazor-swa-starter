#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RUN_DIR="$REPO_ROOT/.azurite/run"
PIDS_FILE="$RUN_DIR/e2e.pids"
TEMP_DIR="$(mktemp -d)"
PORTS=(20020 20021 20022 20023 20024 20025)
STARTED=0

cleanup() {
  local exit_code=$?
  trap - EXIT
  if [ "$STARTED" -eq 1 ] && [ -f "$PIDS_FILE" ]; then
    env SWA_PORT=20020 WEB_PORT=20021 API_PORT=20022 \
      AZURITE_BLOB_PORT=20023 AZURITE_QUEUE_PORT=20024 AZURITE_TABLE_PORT=20025 \
      "$SCRIPT_DIR/stop-e2e.sh" || exit_code=1
  fi
  rm -rf "$TEMP_DIR"
  exit "$exit_code"
}
trap cleanup EXIT

listener_pid() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true
}

for port in "${PORTS[@]}"; do
  pid="$(listener_pid "$port")"
  if [ -n "$pid" ]; then
    echo "FAIL: port $port is already listening (pid $pid); refusing to stop an unrelated process" >&2
    exit 1
  fi
done
if [ -f "$PIDS_FILE" ]; then
  echo "FAIL: $PIDS_FILE already exists; refusing to overwrite recorded process IDs" >&2
  exit 1
fi

git -C "$REPO_ROOT" status --porcelain=v1 --untracked-files=all > "$TEMP_DIR/status.before"
git -C "$REPO_ROOT" ls-files -z | xargs -0 shasum -a 256 > "$TEMP_DIR/hashes.before"

STARTED=1
env SWA_PORT=20020 WEB_PORT=20021 API_PORT=20022 \
  AZURITE_BLOB_PORT=20023 AZURITE_QUEUE_PORT=20024 AZURITE_TABLE_PORT=20025 \
  "$SCRIPT_DIR/start-e2e.sh"
if [ ! -f "$PIDS_FILE" ]; then
  echo "FAIL: start-e2e.sh did not create $PIDS_FILE" >&2
  exit 1
fi

crash_pid=""
while IFS=: read -r name pid _port; do
  if [ "$name" = "swa" ] && [[ "$pid" =~ ^[0-9]+$ ]]; then
    crash_pid="$pid"
    break
  fi
done < "$PIDS_FILE"
if [ -z "$crash_pid" ]; then
  echo "FAIL: no recorded SWA process PID found in $PIDS_FILE" >&2
  exit 1
fi

kill -9 "$crash_pid"
echo "Killed recorded SWA PID $crash_pid with SIGKILL while the stack was running."
env SWA_PORT=20020 WEB_PORT=20021 API_PORT=20022 \
  AZURITE_BLOB_PORT=20023 AZURITE_QUEUE_PORT=20024 AZURITE_TABLE_PORT=20025 \
  "$SCRIPT_DIR/stop-e2e.sh"
STARTED=0

remaining=""
for port in "${PORTS[@]}"; do
  pid="$(listener_pid "$port")"
  if [ -n "$pid" ]; then
    remaining="$remaining $port(pid=$pid)"
  fi
done
if [ -n "$remaining" ]; then
  echo "FAIL: listeners remain after stopping the recorded process groups:$remaining" >&2
  exit 1
fi

git -C "$REPO_ROOT" status --porcelain=v1 --untracked-files=all > "$TEMP_DIR/status.after"
git -C "$REPO_ROOT" ls-files -z | xargs -0 shasum -a 256 > "$TEMP_DIR/hashes.after"
if ! cmp -s "$TEMP_DIR/status.before" "$TEMP_DIR/status.after"; then
  echo "FAIL: git status --porcelain changed while the stack ran" >&2
  diff -u "$TEMP_DIR/status.before" "$TEMP_DIR/status.after" >&2 || true
  exit 1
fi
if ! cmp -s "$TEMP_DIR/hashes.before" "$TEMP_DIR/hashes.after"; then
  echo "FAIL: one or more tracked files changed while the stack ran" >&2
  diff -u "$TEMP_DIR/hashes.before" "$TEMP_DIR/hashes.after" >&2 || true
  exit 1
fi

echo "PASS: git status --porcelain and all tracked file hashes are unchanged after SIGKILL and cleanup."
