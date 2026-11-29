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

It checks tool versions, that the solution builds, that the dev ports are free, that
`swa-cli.config.json` agrees with `scripts/ports.env`, and that a Playwright Chromium browser is
cached — and starts nothing itself. It exits non-zero on the first real problem and prints what
to run to fix it.

## Running the stack

```sh
./scripts/start-local.sh
# open http://localhost:4280 — the SWA CLI proxy, not the Blazor dev server directly
./scripts/stop-local.sh
```

`start-local.sh` starts Azurite, the Functions host (`func start`), the Blazor dev server
(`dotnet run`), and the SWA CLI proxy, in that order, waiting for each to actually respond before
starting the next. It's idempotent — a service already listening on its port is left alone — and
detaches on success. `stop-local.sh` kills only the PIDs `start-local.sh` recorded (plus each
one's forked child that ends up holding the actual listening socket), never a blanket
process-name kill. Logs land in `.azurite/logs/*-local.log`.

For the E2E variant (same stack, `WasmApplicationEnvironmentName=E2E` so the Blazor app loads
`wwwroot/appsettings.E2E.json` instead of `appsettings.Development.json`), use
`./scripts/start-e2e.sh` / `./scripts/stop-e2e.sh` — see [`TESTING.md`](TESTING.md) for running
tests against it.

The scheduled item cleanup uses the separate timer-only host at `src/App.Cleanup`. To run it
locally, start Azurite and run `func start` from that directory. Its committed
`local.settings.json` defaults to daily cleanup with a 14-day retention window.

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

`swa-cli.config.json` is static JSON and can't source `ports.env`, so it duplicates the same
numbers; `scripts/validate-environment.sh` asserts the two agree.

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
