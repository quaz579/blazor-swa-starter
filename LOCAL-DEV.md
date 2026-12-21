# Local development

## Prerequisites

- .NET SDK matching [`global.json`](global.json)
- Node 22.x
- [Azure Functions Core Tools](https://learn.microsoft.com/azure/azure-functions/functions-run-local) v4 (`func`)
- [SWA CLI](https://azure.github.io/static-web-apps-cli/) (`npm i -g @azure/static-web-apps-cli@2.1.0`)
- Azurite **>= 3.37.0** — `Azure.Storage.Blobs` 12.29.2 (used by `App.Api`) negotiates Storage
  REST API version `2026-06-06`; older Azurite builds reject that version and every blob call
  fails. The start scripts pin this for you (a global `azurite` install if present, else
  `npx --yes azurite@^3.37.0`), so it matters mainly if you run a standalone Azurite yourself.

Check all of this at once:

```sh
bash scripts/validate-environment.sh
```

It checks tool versions, that the solution builds, that the dev ports are free, that the local
port readers use the effective values from `scripts/ports.env` and environment overrides, and
that a Playwright Chromium browser is cached — and starts nothing itself. It also runs
`scripts/test-local-port-readers.mjs` in temporary scratch copies to cover default ports, a
file-assigned block, environment overrides, startup-script drift, and the SWA output directory.
It exits non-zero on a real problem and prints what to run to fix it.

## Running the stack

```sh
./scripts/start-local.sh
# open http://localhost:4280 — the SWA CLI proxy, not the Blazor dev server directly
./scripts/stop-local.sh
```

`start-local.sh` starts Azurite, the Functions host (`func start`), the Blazor dev server
(`dotnet run`), and the SWA CLI proxy, in that order, waiting for each to actually respond before
starting the next. It's idempotent — a service already listening on its port is left alone — and
detaches on success. `stop-local.sh` stops only the recorded process IDs and their process groups.
Logs land in `.azurite/logs/*-local.log`.

For the E2E variant (same stack, `WasmApplicationEnvironmentName=E2E`), use
`./scripts/start-e2e.sh` / `./scripts/stop-e2e.sh` — see [`TESTING.md`](TESTING.md) for running
tests against it.

## Ports

Defined once in [`scripts/ports.env`](scripts/ports.env) — never hardcode one elsewhere:

| Service | Port |
|---|---|
| SWA CLI proxy (what you open/test against) | 4280 |
| Blazor dev server | 5158 |
| Functions host | 7071 |
| Azurite blob | 10000 |
| Azurite queue | 10001 |
| Azurite table | 10002 |

These are the shipped defaults. Assign an app-specific block by changing the six values in
`scripts/ports.env`; environment variables with the same names can override those values. Start
scripts resolve the effective values into the ignored `.azurite/run/local-ports.env` file, then
pass them through each tool's command-line options. The Blazor client uses the current origin, so
API requests go through the SWA proxy. No runtime command rewrites tracked configuration. Pass the
same environment overrides to the start and test commands when using an environment-assigned
custom block.

The checker validates the effective inputs, generated ignored config path, start-script arguments,
and runtime readers; it does not compare fallback literals in tracked SWA or Functions config to
the selected block. It also checks the SWA `outputLocation`. The
`.devcontainer/devcontainer.json` forwarding list stays at the shipped defaults because it is read
when the VM is created, not by the local runtime. It is not part of the local port reader check.

The start scripts enable `TEST_RESET_ENABLED=true` only for the local Functions process and
wait for `/api/health/ready`. Set `TEST_RESET_ENABLED=false` (or an empty value) to test the
blank 404 guard. `APP_ENVIRONMENT=production` always disables reset and the sample seed.
They generate an ignored local SWA configuration permitting the reset hook; the deployed
configuration continues to deny it. Seed/reset registration and write hold-off live in `AGENTS.md`.
To restore fixtures, call `POST /api/__test/reset-to-seed` through the SWA proxy or Functions
port; the response must match `tests/seed-manifest.json` plus its sorted `stores` list.

## Storage connection

`App.Api`'s `BlobJsonStore<T>` resolves its connection string in order:
`AZURE_STORAGE_CONNECTION_STRING` → `AzureWebJobsStorage` → `UseDevelopmentStorage=true`. Locally
this always lands on the Azurite connection string; `src/App.Api/local.settings.json` is
deliberately committed (it holds only `UseDevelopmentStorage=true`) so a fresh clone runs with
zero setup.

Field encryption also needs no local setup. With no encryption settings, nonproduction mode,
and loopback Azurite storage with no deployed account identity configured, the API selects its
public development-only key and logs a warning. local.settings.json contains no encryption key.
See [Security/README.md](src/App.Api/Security/README.md) for the default's limits and production
configuration.
