# AGENTS.md

This is the agent contract for `blazor-swa-starter`. Read it before touching anything. It is
the canonical description of how this repo works — not a summary of one; if something here
looks stale, fix it here rather than writing a second doc that disagrees with it.

## What this is

A Blazor WebAssembly PWA + an Azure Functions **isolated-worker** managed API, deployed to
**Azure Static Web Apps (Free tier)**, provisioned end-to-end by Terraform. The domain is
deliberately generic (the `Item` sample, a JSON blob per item) so the shape generalizes to a real feature.
The starter's Items sample is removed from generated products; don't recreate it, and delete sample code or tests your product doesn't need. Use any sample as a pattern, not as code to keep.
It exists so an agent can clone it and stand up a deployed app unattended — see `DEPLOY.md`.

## Dependency graph — one direction only

```
App.Core  ◄──  App.Api
App.Core  ◄──  App.Web
```

`App.Core` (models + storage/security interfaces) has zero `ProjectReference`s — it never references
`App.Api` or `App.Web`. Verify this yourself by reading `src/App.Core/App.Core.csproj` rather
than assuming it's still true after a change. `App.Api` and `App.Web` each reference `App.Core`
only; `App.Tests` is the one project allowed to reference all three.

## Storage contract

`App.Core.Storage.IBlobJsonStore<T>` is the shared JSON-object storage boundary:

- Keys must be non-null, non-empty, and not all whitespace; they must contain neither path
  separators (`/` or `\`) nor `..`.
- `ListKeysAsync(prefix)` accepts a non-null prefix, including an empty prefix or forward
  slashes. Backslashes and `..` are prohibited. It returns matching keys without promising a
  sort order.
- `GetAsync` returns null for a missing item or backing container; otherwise it returns the
  decoded value. `PutAsync` overwrites an existing value. `DeleteAsync` returns true when it
  deletes an item and false when that item is absent.
- Invalid keys and prohibited prefix characters throw `ArgumentException` before storage
  interaction. Cancellation and operational or JSON serialization/deserialization failures
  propagate to callers; they are not converted into missing-item results.

## Building blocks — use these, never write your own

- Protect sensitive string fields with App.Core.Security.IFieldProtector and a stable purpose
  string that identifies the field and record. Do not hand-roll cryptography or add product-
  specific encryption-key settings. Follow
  [src/App.Api/Security/README.md](src/App.Api/Security/README.md).
- Use `IVersionedBlobJsonStore<T>` for optimistic concurrency on JSON blobs. Do not implement
  another ETag repository over the Azure SDK. See
  [src/App.Api/Storage/README.md](src/App.Api/Storage/README.md).
- Use the registered TimeProvider for time-sensitive behavior; do not add another clock
  abstraction.

## Task → agent routing

Route work to the agent whose lane it falls in. Each agent's own file (`agents/<name>.md`)
is the authority on its hard rules — this table is just the dispatch.

| When the task is... | Delegate to |
|---|---|
| A new vertical feature: a new domain model, a new Functions endpoint, a new Blazor page/component, "add a CRUD endpoint for X" — with tests at every layer it touches | `agents/feature-builder.md` |
| Writing or fixing xunit/bUnit tests, a flaky unit/component test, swapping an assertion or mocking library, measuring test coverage | `agents/test-engineer.md` |
| Playwright specs or page objects, seeding Azurite fixtures, starting/stopping the local full-stack dev environment, browser-verifying a deployed PR preview or live URL | `agents/e2e-validator.md` |
| Provisioning Azure resources, Terraform (`main.tf`/`variables.tf`/`outputs.tf`/`github.tf`/`bootstrap/`), a GitHub Actions workflow, `staticwebapp.config.json`, `swa-cli.config.json`, the devcontainer, a deployment token/secret, PR preview-environment mechanics | `agents/swa-infra.md` |
| Bumping a `.csproj` TargetFramework, upgrading/pinning a NuGet package, creating or editing `global.json`, triaging a bump's build errors, reviewing a package's breaking changes before a major-version adoption | `agents/dotnet-upgrader.md` |
| Updating or reconciling root documentation, fixing stale/contradictory setup or deploy instructions, verifying a documented command still runs, removing PR-summary-style narration that leaked into a doc | `agents/docs-curator.md` |

A cold agent should be able to route correctly from this table alone — that is the point of
having it here instead of leaving routing to guesswork.

`agents/*.md` are the vendor-neutral role contracts and the only files you edit; `.claude/agents/*.md`
is a generated Claude Code view — regenerate it with `scripts/generate-agent-views.sh` after any
change under `agents/`. Each role file's `capabilities` front matter draws from a fixed list
(`files`, `shell`, `browser`, `azure`, `github`); `browser` means reach the public web and/or drive
a browser (there's no separate `web` member). `azure` and `github` are policy markers for which
roles may touch a subscription or a repo secret, not missing tools — both are reached through
`shell`.

## Build / test / run — every command below was run in this repo and observed to work

| Command | What it does |
|---|---|
| `dotnet restore BlazorSwaStarter.sln` | Restore NuGet packages for all four projects |
| `dotnet build BlazorSwaStarter.sln -c Release --no-restore` | Build Core, Api, Web, Tests |
| `dotnet test BlazorSwaStarter.sln -c Release --no-build` | Run the xunit/bUnit suite (Azurite-backed tests skip cleanly if Azurite isn't up) |
| `./scripts/start-local.sh` ... `./scripts/stop-local.sh` | Bring up Azurite + Functions host + Blazor dev server + SWA CLI proxy for interactive dev; tear down only what it started |
| `./scripts/start-e2e.sh` ... `(cd tests && npm test)` ... `./scripts/stop-e2e.sh` | Same stack, E2E app-settings, then the full Playwright suite |
| `node scripts/test-local-port-readers.mjs` | Scratch-copy regression checks for default, file-assigned, and environment-assigned ports plus reader and output-directory drift |
| `cd tests && npm ci` | Install Playwright/test dependencies |
| `cd tests && npx playwright install --with-deps chromium` | Install the Chromium browser Playwright drives |
| `cd tests && npx playwright test specs/smoke.spec.ts --grep @smoke` | Run only the read-only preview smoke subset |
| `bash scripts/validate-environment.sh` | Preflight: tool versions, solution build, free ports, local port-reader consistency, Playwright browser cache |
| `cd infrastructure/terraform && terraform init / validate / fmt -check -recursive / plan` | Read-only Terraform checks (see `DEPLOY.md` for `apply`) |
| `scripts/generate-agent-views.sh` / `scripts/generate-agent-views.sh --check` | Regenerate `.claude/agents/*.md` from `agents/*.md`, or verify the generated view is up to date |

See `LOCAL-DEV.md` and `TESTING.md` for the full context around each of these.

CI and both local start scripts generate the anonymous, uncached `/version.json` marker and
matching `app-version` HTML meta via `scripts/write-version-marker.mjs`. Keep `starter-version`
with the copied starter baseline; release maintenance and SHA semantics live in `DEPLOY.md`.
Generated marker/HTML files are ignored. The script regression checks run through xunit and
require Node.js alongside .NET.

## Runtime mode convention

Products read runtime mode only through `App.Api.AppEnvironment.Current` (`"development"` or
`"production"`) and `AppEnvironment.IsProduction`; never invent per-app setting names such as
`<APP>_ENVIRONMENT`. The helper reads only `APP_ENVIRONMENT`, trims whitespace and lowercases
it: exactly `"production"` means production; unset, empty, whitespace, and every other value
(including `"prod"`, `"staging"`, and `"development"`) mean development. There is no fallback to
`AZURE_FUNCTIONS_ENVIRONMENT`, `DOTNET_ENVIRONMENT`, or `ASPNETCORE_ENVIRONMENT`.

The factory sets Terraform `app_environment = "production"` at provisioning; its default is
`"development"`. The existing `environment` variable only names resources. SWA PR preview
environments inherit `APP_ENVIRONMENT=production`, so they also report production runtime mode.
Their generated `storage-mode.json` selects a separate shared preview storage account for blobs
and tables, including POC auth. Terraform supplies expected production and preview account names;
the API verifies the resolved account against the active mode and fails closed on missing settings,
invalid storage configuration, or identity mismatch. Every HTTP function maps these configuration
errors to 503 with a safe JSON error and `storageMode`. Local Azurite runs with neither expected
name report `storageIdentity=unverified`; deployed health reports `verified` and the resolved
account name.
This convention does not change existing behavior, including the opt-in POC auth scaffold.

The Blazor WebAssembly client never reads or invents its own mode setting; when the UI needs the
runtime mode, it gets it from an API response backed by `AppEnvironment`. Seed demo/fixture data at host startup through `EnsureSeededAsync`, never lazily on first request. POC auth users are the one exception: the factory's test reset spares the auth tables.

## Seed and reset contract

`ISeedData.EnsureSeededAsync(CancellationToken)` runs at host startup in every runtime mode.
Use fixed IDs and upsert the same rows on every call; expose the dataset's string `Version`.
Register a product seed as `services.AddSingleton<ISeedData, ProductSeed>()` before
`services.AddSeedContract()`. Without a seed registration, `EmptySeedData` reports version `"0"`.
The Items sample registers only outside production; deliberate production seeds are a product choice.
Removing Items and its registrations leaves the empty-seed contract functional.

Explicitly register each business container/table once as `ISeedStore` (`Kind` is `blob` or
`table`, `Name` is the physical name). For blobs use `new BlobSeedStore("container")`;
for tables register one `TableSeedStore("table")` instance both as itself and `ISeedStore`.
Use its `UpsertAsync`/`DeleteAsync` for table writes and `IBlobJsonStore<T>` for JSON blob writes.
Other business write paths must wrap their entire storage mutation in
`ResetGate.Shared.WriteAsync`; raw SDK writes bypass this contract. Never register auth tables
(`pocusers`, `pocsessions`) or host/system containers. Reset enumerates only registered stores.

Anonymous `GET /api/health/ready` returns 503 `{ready:false}` until startup seeding succeeds,
then 200 `{ready:true,seed_version:"..."}`; failure is logged and stays unready.
`POST /api/__test/reset-to-seed` accepts no body. It returns a blank 404 unless runtime mode
is nonproduction, `TEST_RESET_ENABLED` is exactly `true`, the connecting peer is loopback,
and every `X-Forwarded-For` hop is loopback. The guard checks original Functions invocation
headers as well as the peer/chain captured before worker middleware; the host proxy rewrites
forwarded headers on its way to the worker. Only local start scripts enable the setting.
Deployed SWA denies `/api/__test/*`; local scripts generate an emulator config permitting the
route while retaining its runtime guards. The POC auth enable script preserves the deployed deny rule.

Reset clears registered stores, calls the seed, then returns
`{seed_version,tables:{name:count},blobs:{container:count},stores:["blob:container","table:name"]}`.
Every registered store appears, including empty ones; `stores` is sorted ordinally.
A concurrent reset returns 409 `{busy:true}`. The process-wide gate reserves reset before draining
in-flight store writes and holds new writes through the app's stores until reset and counting
finish; reads proceed.
The reset's own seed writes may pass the gate. This does not coordinate multiple worker processes.
`tests/seed-manifest.json` contains exactly `{seed_version,tables,blobs}`; the thin fixture
client calls the hook at `BASE_URL` and checks the full response against it before each fixture test.
Products update this manifest with their seed and store registrations.

## Opt-in POC auth scaffold

Inert by default: with no seed and no flag, `/api/auth/*` returns 404, the Blazor sign-in UI is
hidden, and every route behaves as before. It turns on when `tests/helpers/factory-poc-auth.json`
exists and `node scripts/enable-poc-auth.mjs` has run (it writes
`src/App.Api/PocAuth/PocAuthSeed.g.cs`, sets `PocAuth:Enabled` in
`src/App.Web/wwwroot/appsettings.json`, and preserves the test reset deny route). The API also honors the `POC_AUTH_ENABLED=true` app
setting with no seed, and `POC_AUTH_ENABLED=false` forces it off.

- Browser session initialization shares one in-flight probe across callers. Each attempt has a
  25-second default deadline; a failed attempt retries once after a one-second backoff. The
  timeout, clock, and backoff are injectable. Exhausted transport, timeout, server, or invalid-response
  failures set `ProbeFailed` without caching initialization as successful. A later `InitializeAsync`
  can try again. Navigation, Login, and Change password show "Couldn't check sign-in" with a Retry
  button; they do not present a failed check as signed-out. A 401 or `authenticated:false` is a
  successful signed-out check. Newer auth commands supersede older pending commands and probes,
  including failures; a late password-change 401 cannot clear a newer login. Disabled auth makes
  no probe and shows no auth or retry UI.
- Users live in Table Storage (`pocusers`): PBKDF2-SHA512, 220,000 iterations, per-user salt,
  iteration count stored per row. Seeded idempotently on first use from `PocAuthSeed.g.cs`.
- `POST /api/auth/login` `{username,password}` -> 200 `{username,roles}` + `poc_session` cookie
  (HttpOnly, SameSite=Lax, Secure only over HTTPS), 400 bad body, 401 bad credentials.
  `POST /api/auth/logout` -> 204 + `Max-Age=0`. Failed browser sign-out keeps the current identity
  visible and offers retry until the server confirms success. Browser auth commands return HTTP,
  network, and internal-timeout failures as error results; caller-requested cancellation propagates.
  Browser identities require a nonblank username and nonblank role entries; an empty roles array is valid.
  `GET /api/auth/me` -> always 200, `{"authenticated":false}` or `{"authenticated":true,"username","roles"}`; only gated endpoints return 401.
  `POST /api/auth/change-password` `{currentPassword,newPassword}` (signed in only) -> 204, 400 for a wrong
  current password, a weak new one (8 to 128 characters with a letter and a digit, different from the
  current one) or a bad body, 401 when anonymous, and 409 `{error}` if a concurrent password update
  wins (retry with the new current password). It writes a fresh salt and hash and attempts to revoke
  the caller's other sessions. If the password changes but revocation fails, it returns 200 `{warning}`
  instead of 204; the password has still changed and other sessions may remain active. A browser
  that cannot read the 200 warning displays a fallback warning that revocation could not be confirmed.
  The signed-in nav link and `/change-password` page are always available when
  auth is enabled. A changed password survives restarts because seeding never overwrites an existing user.
  `GET /api/health` stays anonymous.
- Gate a Function with `PocAuthService.RequireSessionAsync(req, role)`; if the Items sample is present,
  its `POST`/`DELETE` `/api/items` are already gated when enabled; gate your own write endpoints the same way. Keep Static Web App routing open so these requests reach the API.
- Write response bodies with `WriteAsJsonAsync`/`WriteStringAsync` only.
- Specs: `tests/specs/poc-auth.spec.ts` skips itself without the fixture; `loginAs(page, user)` in
  `tests/helpers/poc-auth.ts` works against the SWA emulator and a deployed `BASE_URL`.
- Fixture shape: `{"users":[{"username","password","displayName?","roles":[...]}]}`.

## TDD expectation and test naming

Every layer a change touches gets a test at that layer before the change is considered done —
`feature-builder`'s hard rule is that a slice with no test at a touched layer is incomplete
even if everything else is green. `test-engineer`'s hard rule is the other half: a red test
gets fixed by fixing whichever side is actually wrong (test or app), stated explicitly as a
verdict — never by weakening an assertion, skipping the test, or loosening a match to make it
pass.

Test methods in `src/App.Tests/` follow `MethodName_Scenario_ExpectedBehavior`, e.g.
`GetOrders_NoOrdersStored_Returns200WithEmptyArray`, `CreateOrder_NameExceeds100Chars_Returns400WithErrorBody`.
Match this convention for new tests; don't invent a different shape.

## Where things live

```
blazor-swa-starter/
├── src/App.Core/               domain models + storage/security interfaces — no Azure SDK, no ProjectReferences
├── src/App.Api/                Azure Functions isolated-worker app; BlobJsonStore<T> impl; the managed API
├── src/App.Web/                Blazor WebAssembly PWA
├── src/App.Tests/               xunit + bUnit + NSubstitute + AwesomeAssertions, mirroring Core/Api/Web
├── tests/                      Playwright E2E: playwright.config.ts, pages/, specs/, helpers/ (incl. the Azurite fixture seeder)
├── scripts/                    ports.env plus start/stop for the local and e2e stacks, validate-environment.sh, enable-poc-auth.mjs
├── infrastructure/terraform/    provisions every Azure resource and writes the GitHub Actions deploy-token secret
├── agents/                      the six vendor-neutral role contracts this file routes to
├── .claude/agents/              generated Claude Code view — do not edit; regenerate with scripts/generate-agent-views.sh
├── .devcontainer/               devcontainer.json + setup.sh
└── .github/workflows/            ci.yml, pr-cleanup.yml, copilot-setup-steps.yml
```

## Canonical documentation

The fixed root documentation set is `README.md`, `AGENTS.md`, `DEPLOY.md`, `LOCAL-DEV.md`,
`TESTING.md`, and `.github/copilot-instructions.md`. The existing `CLAUDE.md` remains a
one-line pointer to this file. The role contracts under `agents/` and their generated view under
`.claude/agents/` are contracts, not docs. Each root-doc topic has one home: deployment lives in
`DEPLOY.md`, testing in `TESTING.md`, and so on.

The code-adjacent how-to READMEs in `src/App.Api/Security/` and `src/App.Api/Storage/` are
deliberate exceptions for the reusable building blocks implemented there. Keep their usage,
configuration, and test examples beside that code, and link to them from the root docs. Do not
add other Markdown documentation files or subdirectory READMEs; put their content in the root
doc that owns the topic.

## How to prove your change works

Three tiers, in order, each cheaper to run than the next:

1. **Local unit tests.** `dotnet test BlazorSwaStarter.sln -c Release`. Fast, no external
   services required (Azurite-gated tests skip cleanly without an emulator).
2. **Local E2E through the SWA CLI proxy.** `./scripts/start-e2e.sh`, then `cd tests && npm test`,
   then `./scripts/stop-e2e.sh` — always the pair, including on failure. This is a full
   Azurite + Functions + Blazor + SWA-proxy stack, and it is what CI's `e2e` job runs.
3. **The PR preview environment.** Every PR gets a live Static Web Apps preview slot deployed
   by CI. **Previews use a separate shared preview storage account**, selected by a generated deploy
   marker. They still inherit `APP_ENVIRONMENT=production`; PRs share preview data. Only tests in
   `tests/specs/smoke.spec.ts` selected with `--grep @smoke` may run against a preview or live URL.
   Other specs also carry `@smoke` for the factory's deployed-app check, so the tag alone does
   not define preview eligibility. Run `cd tests && npx playwright test specs/smoke.spec.ts --grep @smoke`;
   CI's `smoke-preview` job enforces this selection automatically. You must not run the full suite or any write path (`POST`/`DELETE`
   against any write endpoint) against a preview or live URL by hand. Deployed smoke requires
   `storageIdentity=verified` and the expected mode; local smoke accepts Azurite's `unverified` identity.

## Ports: single source of truth

`scripts/ports.env` is the *only* place default port numbers are written. The local start scripts
read it through `scripts/local-ports.mjs`, resolve environment overrides into ignored
`.azurite/run/local-ports.env`, then pass the effective ports through tool options.
`tests/helpers/ports.ts` parses the source file and applies the same overrides. The Blazor client
uses the same-origin SWA proxy base; the remote devcontainer forwarding list stays at defaults
because the VM reads it during creation.
`scripts/check-local-port-readers.mjs` checks the runtime inputs, generated-config path, start
flags, and port readers; it also guards the SWA `outputLocation`. It does not compare tracked
fallback port literals to the effective block. `scripts/test-local-port-readers.mjs` covers
default, file-assigned, and environment-assigned blocks plus deliberate drift in scratch copies;
`scripts/validate-environment.sh` runs both the checker and regression script without writing
generated configuration into the repository.
