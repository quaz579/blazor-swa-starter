#!/usr/bin/env bash
# End-to-end preflight: verifies required tools/versions, that the solution
# builds, that the dev ports are free, that local port readers agree with the
# effective port values, and that Playwright browsers are installed. Starts no services
# and leaves the machine exactly as it found it.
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

FAILURES=0

fail() {
  echo "FAIL: $1" >&2
  FAILURES=$((FAILURES + 1))
}

ok() {
  echo "OK: $1"
}

warn() {
  echo "WARN: $1"
}

echo "== Tool versions =="

if [ -f "$REPO_ROOT/global.json" ]; then
  dotnet_version="$(cd "$REPO_ROOT" && dotnet --version 2>/dev/null || true)"
  if [[ "$dotnet_version" == 10.* ]]; then
    ok "dotnet SDK resolves to $dotnet_version via global.json"
  else
    fail "dotnet --version resolved to '$dotnet_version', expected a 10.x SDK (check global.json / installed SDKs)"
  fi
else
  fail "global.json not found at repo root"
fi

if command -v node >/dev/null 2>&1; then
  node_version="$(node --version)"
  node_major="${node_version#v}"
  node_major="${node_major%%.*}"
  if [ "$node_major" -ge 22 ] 2>/dev/null; then
    ok "node $node_version"
  else
    fail "node $node_version found, need >= 22.x"
  fi
else
  fail "node not found on PATH"
fi

if command -v npm >/dev/null 2>&1; then
  ok "npm $(npm --version)"
else
  fail "npm not found on PATH"
fi

if command -v func >/dev/null 2>&1; then
  func_version="$(func --version 2>/dev/null || true)"
  if [[ "$func_version" == 4.* ]]; then
    ok "Azure Functions Core Tools $func_version"
  else
    fail "func --version returned '$func_version', expected 4.x"
  fi
else
  fail "func (Azure Functions Core Tools) not found on PATH"
fi

if command -v swa >/dev/null 2>&1; then
  swa_version="$(swa --version 2>/dev/null || true)"
  if [[ "$swa_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
     [ "$(printf '%s\n' "$swa_version" "2.1.0" | sort -V | head -n1)" = "2.1.0" ]; then
    ok "SWA CLI $swa_version (>= 2.1.0)"
  else
    fail "swa --version returned '$swa_version', expected >= 2.1.0"
  fi
else
  fail "swa (Static Web Apps CLI) not found on PATH"
fi

azurite_version=""
if command -v azurite >/dev/null 2>&1; then
  azurite_version="$(azurite --version 2>/dev/null | tail -n1 || true)"
else
  azurite_version="$(npx --yes "azurite@^3.37.0" --version 2>/dev/null | tail -n1 || true)"
fi
if [ -n "$azurite_version" ] && printf '%s\n' "$azurite_version" "3.37.0" | sort -V | head -n1 | grep -q '^3.37.0$'; then
  ok "azurite $azurite_version (>= 3.37.0)"
else
  fail "could not confirm azurite >= 3.37.0 (got '${azurite_version:-none}')"
fi

echo ""
echo "== dotnet build =="

sln="$(find "$REPO_ROOT" -maxdepth 1 -name '*.sln' | head -n1 || true)"
if [ -n "$sln" ]; then
  if (cd "$REPO_ROOT" && dotnet build "$sln" -c Release --nologo >/tmp/validate-build.log 2>&1); then
    ok "dotnet build succeeded ($sln)"
  else
    fail "dotnet build failed, see /tmp/validate-build.log"
    tail -n 30 /tmp/validate-build.log >&2
  fi
else
  warn "no .sln found at repo root yet, skipping dotnet build check"
fi

echo ""
echo "== Ports free =="

listener_pid() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true
}

occupied=""
for port in "$SWA_PORT" "$WEB_PORT" "$API_PORT" "$AZURITE_BLOB_PORT" "$AZURITE_QUEUE_PORT" "$AZURITE_TABLE_PORT"; do
  pid="$(listener_pid "$port")"
  if [ -n "$pid" ]; then
    occupied="$occupied $port(pid=$pid)"
  fi
done
if [ -n "$occupied" ]; then
  fail "ports already in use:$occupied — run stop-local.sh / stop-e2e.sh first"
else
  ok "all dev ports free ($SWA_PORT, $WEB_PORT, $API_PORT, $AZURITE_BLOB_PORT, $AZURITE_QUEUE_PORT, $AZURITE_TABLE_PORT)"
fi

echo ""
echo "== Local port readers =="

if node "$SCRIPT_DIR/check-local-port-readers.mjs"; then
  ok "local port readers agree with effective ports"
else
  fail "local port readers drifted from effective ports (see errors above)"
fi

if node "$SCRIPT_DIR/test-local-port-readers.mjs"; then
  ok "local port reader regression scenarios passed in scratch copies"
else
  fail "local port reader regression scenarios failed"
fi

echo ""
echo "== Playwright browsers =="

tests_dir="$REPO_ROOT/tests"
if [ ! -f "$tests_dir/package.json" ]; then
  warn "tests/package.json not found yet, skipping Playwright check"
else
  if [ -d "$tests_dir/node_modules/@playwright/test" ]; then
    ok "tests/node_modules/@playwright/test installed"
  else
    fail "tests/node_modules/@playwright/test missing — run npm ci in tests/"
  fi
  # Only one of the two cache locations exists on any given OS, so find always
  # exits non-zero; under `set -o pipefail` that would sink the whole pipeline
  # regardless of what it matched.
  if { find "$HOME/Library/Caches/ms-playwright" "$HOME/.cache/ms-playwright" \
        -maxdepth 1 -iname 'chromium-*' 2>/dev/null || true; } | grep -q .; then
    ok "Playwright chromium browser cached"
  else
    fail "no Playwright chromium browser cache found — run: (cd tests && npx playwright install --with-deps chromium)"
  fi
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "All checks passed."
  exit 0
else
  echo "$FAILURES check(s) failed."
  exit 1
fi
