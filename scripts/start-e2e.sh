#!/usr/bin/env bash
# Starts Azurite, the Functions API host, the Blazor dev server (E2E config),
# and the SWA CLI proxy for automated E2E testing (local or CI). Waits for
# each service to actually respond before returning. Idempotent: a service
# already listening on its port is left alone. Detaches on success; use
# stop-e2e.sh to tear down what this script started.
set -euo pipefail
set -m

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
node "$SCRIPT_DIR/write-local-port-config.mjs"
node "$SCRIPT_DIR/write-version-marker.mjs"
node "$SCRIPT_DIR/write-local-swa-config.mjs"
RUN_DIR="$REPO_ROOT/.azurite/run"
LOG_DIR="$REPO_ROOT/.azurite/logs"
AZURITE_DATA_DIR="$REPO_ROOT/.azurite/e2e"
PIDS_FILE="$RUN_DIR/e2e.pids"
azurite_connection_string="DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:$AZURITE_BLOB_PORT/devstoreaccount1;QueueEndpoint=http://127.0.0.1:$AZURITE_QUEUE_PORT/devstoreaccount1;TableEndpoint=http://127.0.0.1:$AZURITE_TABLE_PORT/devstoreaccount1;"

mkdir -p "$RUN_DIR" "$LOG_DIR" "$AZURITE_DATA_DIR"
: > "$PIDS_FILE"

listener_pid() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true
}

record_pid() {
  echo "$1:$2:$3" >> "$PIDS_FILE"
}

# curl -s without -f: any HTTP response (even a 4xx) proves the server is up.
port_responds() {
  curl -s -o /dev/null "$1"
}

http_ok() {
  curl -sf -o /dev/null "$1"
}

wait_for() {
  local name="$1" timeout="$2" log="$3"; shift 3
  local i=0
  until "$@" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -ge "$timeout" ]; then
      echo "ERROR: $name did not become ready within ${timeout}s" >&2
      if [ -f "$log" ]; then
        echo "--- last 20 lines of $log ---" >&2
        tail -n 20 "$log" >&2
      fi
      exit 1
    fi
    if [ $((i % 10)) -eq 0 ]; then
      echo "  ...still waiting for $name (${i}s/${timeout}s)"
    fi
    sleep 1
  done
}

echo "Starting E2E test environment..."

# Prefer a globally installed azurite binary (the CI workflow installs one
# alongside func/swa) so this never blocks on a cold npx download; npx is
# only a fallback for environments where azurite isn't preinstalled.
if command -v azurite >/dev/null 2>&1; then
  azurite_cmd=(azurite)
else
  azurite_cmd=(npx --yes azurite@^3.37.0)
fi

if [ -n "$(listener_pid "$AZURITE_BLOB_PORT")" ]; then
  echo "Azurite already running on port $AZURITE_BLOB_PORT, leaving it alone"
else
  "${azurite_cmd[@]}" --silent \
    --location "$AZURITE_DATA_DIR" \
    --blobPort "$AZURITE_BLOB_PORT" \
    --queuePort "$AZURITE_QUEUE_PORT" \
    --tablePort "$AZURITE_TABLE_PORT" \
    > "$LOG_DIR/azurite-e2e.log" 2>&1 &
  azurite_pid=$!
  record_pid "azurite" "$azurite_pid" "$AZURITE_BLOB_PORT"
  wait_for "Azurite" 120 "$LOG_DIR/azurite-e2e.log" port_responds "http://127.0.0.1:$AZURITE_BLOB_PORT/"
  echo "Azurite started (pid $azurite_pid) - http://127.0.0.1:$AZURITE_BLOB_PORT"
fi

if [ -n "$(listener_pid "$API_PORT")" ]; then
  echo "Functions API already running on port $API_PORT, leaving it alone"
else
  (cd "$REPO_ROOT/src/App.Api" && TEST_RESET_ENABLED="${TEST_RESET_ENABLED-true}" AZURE_STORAGE_CONNECTION_STRING="$azurite_connection_string" AzureWebJobsStorage="$azurite_connection_string" exec func start --port "$API_PORT") > "$LOG_DIR/func-e2e.log" 2>&1 &
  func_pid=$!
  record_pid "func" "$func_pid" "$API_PORT"
  wait_for "Functions API" 60 "$LOG_DIR/func-e2e.log" http_ok "http://localhost:$API_PORT/api/health/ready"
  echo "Functions API started (pid $func_pid) - http://localhost:$API_PORT"
fi

if [ -n "$(listener_pid "$WEB_PORT")" ]; then
  echo "Blazor dev server already running on port $WEB_PORT, leaving it alone"
else
  # Standalone WASM selects appsettings.E2E.json through its build property.
  (cd "$REPO_ROOT/src/App.Web" && EnableStaticAssetsDevelopmentCaching=true exec dotnet run -p:WasmApplicationEnvironmentName=E2E --urls "http://localhost:$WEB_PORT") > "$LOG_DIR/web-e2e.log" 2>&1 &
  web_pid=$!
  record_pid "web" "$web_pid" "$WEB_PORT"
  wait_for "Blazor dev server" 60 "$LOG_DIR/web-e2e.log" http_ok "http://localhost:$WEB_PORT/"
  echo "Blazor dev server started (pid $web_pid) - http://localhost:$WEB_PORT"
fi

if [ -n "$(listener_pid "$SWA_PORT")" ]; then
  echo "SWA CLI already running on port $SWA_PORT, leaving it alone"
else
  # swa-cli.config.json already points appDevserverUrl/apiDevserverUrl at the
  # servers started above, so swa start proxies them rather than relaunching.
  (cd "$REPO_ROOT" && exec swa start --swa-config-location "$REPO_ROOT/.azurite/local-swa") > "$LOG_DIR/swa-e2e.log" 2>&1 &
  swa_pid=$!
  record_pid "swa" "$swa_pid" "$SWA_PORT"
  wait_for "SWA CLI" 30 "$LOG_DIR/swa-e2e.log" http_ok "http://localhost:$SWA_PORT/"
  echo "SWA CLI started (pid $swa_pid) - http://localhost:$SWA_PORT"
fi

echo ""
echo "E2E test environment ready:"
echo "  - Azurite:  http://127.0.0.1:$AZURITE_BLOB_PORT"
echo "  - Functions API: http://localhost:$API_PORT"
echo "  - Blazor:   http://localhost:$WEB_PORT"
echo "  - SWA CLI:  http://localhost:$SWA_PORT"
echo ""
echo "Run tests: cd tests && npm test"
echo "Stop with: $SCRIPT_DIR/stop-e2e.sh"
