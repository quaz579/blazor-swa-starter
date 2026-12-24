# Testing

Four tiers, all in `src/App.Tests/` except the last:

| Tier | What | Where |
|---|---|---|
| Unit (xunit) | `App.Core` models, `App.Api` Functions with mocked `IBlobJsonStore<T>` (NSubstitute) | `Models/`, `Functions/` |
| Component (bUnit) | Blazor pages/components, HTTP mocked via `DelegateHttpMessageHandler` | `Web/` |
| Integration (real Azurite) | `BlobJsonStore<T>` against a real blob emulator, no mocked `BlobServiceClient` | `Storage/BlobJsonStoreAzuriteTests.cs` |
| E2E (Playwright) | Full stack through the SWA CLI proxy, real browser | `tests/specs/` |

## Unit + component + integration

```sh
dotnet test BlazorSwaStarter.sln -c Release
```

Runs all three .NET tiers together (bUnit tests build on the xunit runner). The integration
tier's tests are attributed `[AzuriteFact]` (`src/App.Tests/Storage/AzuriteFactAttribute.cs`), a
custom `FactAttribute` that probes the configured Azurite blob port and **skips — not fails —**
when nothing is listening there, so a bare `dotnet test` with no emulator running reports those
tests as skipped rather than failed. Start a standalone Azurite first
(`npx azurite@^3.37.0 --location <dir> --blobPort 10000 --queuePort 10001 --tablePort 10002` for
the shipped default block) to have that tier actually execute.

Run `node --test scripts/demo-item-cleanup.test.mjs` for the scheduled demo cleanup script tests; see [`DEPLOY.md`](DEPLOY.md#demo-item-cleanup) for its public API and repository variables.

Each `BlobJsonStoreAzuriteTests` instance uses a unique `test-<guid>` blob-path prefix and
cleans up only the keys it created in `DisposeAsync`, so tests never collide and a bare
`dotnet test` never needs Azurite up at all — it just skips that tier. CI also runs the .NET
suite after the local E2E stack starts and rejects any skipped tests, so emulator-backed checks
are required by the E2E gate.

The FieldEncryptionTestKit in src/App.Tests/Security/ creates deterministic test key rings and
provides helpers to tamper with or truncate an envelope and change its purpose. For example:

    var protector = FieldEncryptionTestKit.CreateProtector();
    var envelope = protector.Protect("value", "customer:123:email");
    protector.Unprotect(envelope, "customer:123:email").Should().Be("value");

FieldEncryptionTests covers round-trips, randomized envelopes, wrong purposes and keys,
tampering, truncation, malformed configuration, local defaults, production refusal, and key
rotation. FieldEncryptionAzuriteTests stores a protected value through the real blob store and
checks the blob does not contain its plaintext. BlobJsonStoreAzuriteTests also covers versioned
create, replace, conflicts, and ETag changes. Run with Azurite so these [AzuriteFact] tests
execute instead of skip; see the storage and
[versioned-store how-to](src/App.Api/Storage/README.md) and
[encryption how-to](src/App.Api/Security/README.md).

## Test naming and TDD

Method names follow `MethodName_Scenario_ExpectedBehavior`
(`GetOrders_NoOrdersStored_Returns200WithEmptyArray`,
`CreateOrder_NameExceeds100Chars_Returns400WithErrorBody`). Every layer a change touches gets a
test at that layer as part of the change, not after. A failing test gets fixed by fixing
whichever side is actually wrong — never by weakening an assertion, adding `Skip`, or loosening
a match; see `.claude/agents/test-engineer.md` for the full hard rules this repo holds tests to.

## Deterministic timing

Use explicit completion signals for pending work. Await component event handlers; subscribe to
render completion before releasing a deferred response, using `RenderCompletion.AfterAsync`.
Completed HTTP mocks can be asserted immediately after rendering. Do not use `Task.Delay`, sleeps,
bUnit `WaitForState`/`WaitForAssertion` deadlines, or elapsed-time assertions as synchronization.
`ProbeTimeProvider` fires injected session-probe, command-deadline, and retry-backoff timers under
explicit test control. Mock HTTP clients disable their independent real-time deadline. Caller
cancellation tests cancel a pending operation explicitly; synthetic transport exceptions do not
wait for an actual network timeout. The concurrent session-probe regression injects
a controlled five-second deadline to preserve the original scenario: capture pending-state
observations, release the response, and await both callers before running assertions. Keep
assertion work outside the pending window; retain task identity, exact request counts, identity, and notification
assertions. Constrained runs can use `DOTNET_PROCESSOR_COUNT=2` and
`DOTNET_ThreadPool_ForceMaxWorkerThreads=2` with the full unit command. A passing constrained run
does not establish the cause of a failure in a different product suite.

Use fixed timestamps for fixtures and injected clocks for timestamp/expiry assertions. The
Azurite availability check awaits the local connection outcome rather than racing a 500 ms cutoff.
Real emulator integration tests still depend on the emulator's network and storage operations.

Browser tests await observable UI/network completion. `gotoApp` waits for the rendered
`#app main` element before actions begin; document load alone does not mean WASM has booted.
Its 60-second watchdog bounds bootstrap, while the normal action budget applies after readiness.
Deferred session probes freeze browser time so a deliberately held request cannot accidentally
expire while the test drives the UI. Advance virtual time while awaiting WASM continuations; navigation exposes its pending initialization with
`aria-busy`, so stale-probe checks await actual completion before asserting identity. Register
network waiters before releasing route gates and release gates in cleanup. Playwright's test,
action, navigation, and assertion budgets remain failure watchdogs for external browser/server
operations; they must not be used as delays or elapsed-time correctness assertions. Concurrent
password tests assert invariants for any winning request, never a particular scheduling order.

## E2E (Playwright)

```sh
./scripts/start-e2e.sh
cd tests && npm ci && npm test        # every spec under tests/specs/
./scripts/stop-e2e.sh                 # always pair with start, including on failure
```

`./scripts/test-local-port-clean-tree.sh` starts this stack on the 20020 port block, kills the
recorded SWA process with SIGKILL while the stack is running, stops the recorded process groups,
and verifies every tracked file hash and `git status --porcelain` are unchanged. The script
requires all six 20020-block ports to be free.

`node scripts/test-local-port-readers.mjs` checks the port reader contract in temporary scratch
copies. It covers the shipped defaults, six ports assigned in `scripts/ports.env`, the same block
as environment overrides, a hard-coded start-script port, and a changed SWA `outputLocation`.
`scripts/validate-environment.sh` runs this regression script as part of preflight.

Targets the SWA CLI proxy (`http://localhost:4280` from `scripts/ports.env`, resolved in
`tests/helpers/ports.ts` — never hardcode a port in a spec), which is what actually routes
`/api/*` to the Functions host; the Blazor dev server port alone does not. `tests/specs/` covers
CRUD flows, validation, empty/error states, and a guard spec
(`azurite-seed-guard.spec.ts`) that checks the reset response and loopback guards.
`tests/helpers/seed-azurite-fixtures.ts` calls `POST /api/__test/reset-to-seed` at `BASE_URL`
(default: the SWA proxy from `ports.env`) and requires the exact `tests/seed-manifest.json`
version, table/blob counts, and sorted store coverage. It never writes storage directly.
Fixture specs reset before each test, including repeats; the empty-state spec deletes Items
through the authenticated API afterward. Use `npx playwright test --repeat-each 2` to exercise
reader isolation after writes. Startup seeds must finish before `/api/health/ready` returns 200.
The canonical registration, write gate, and runtime guard contract is in `AGENTS.md`.

The Items write gate lives in the API's opt-in POC auth scaffold (see `DEPLOY.md`'s "Write auth").
The ordinary CRUD specs run with auth disabled and no SWA emulator session. Tests tagged
`@smoke` stay unauthenticated and read-only, including anonymous requests that are rejected
without mutation. CI selects only `smoke.spec.ts` explicitly for deployed previews.

With the opt-in POC auth scaffold enabled (see `AGENTS.md`), `tests/specs/poc-auth.spec.ts`
logs in as the fixture user through `loginAs`, exercises session writes, and checks failed
sign-out and delayed session probes, plus failed-check Retry recovery on navigation, Login, and Change password. `change-password.spec.ts` changes local fixture passwords
and restores them in cleanup, including after failed concurrency assertions; it refuses a
non-local target. Its anonymous rejection test runs separately without session or password
cleanup and carries `@smoke`, as does the disabled-auth check. Tests tagged `@prod`
are safe against a live product, may create sessions, and never run against a preview.
With auth disabled,
`poc-auth-disabled.spec.ts` asserts the endpoints are inert and the auth specs skip.

Run the preview smoke subset (see `AGENTS.md`'s "how to prove your change works" and `DEPLOY.md`'s PR-preview section):

```sh
cd tests && EXPECTED_STORAGE_MODE=preview npx playwright test specs/smoke.spec.ts --grep @smoke
```

Previews use a separate account shared by PRs and still inherit `APP_ENVIRONMENT=production`.
The deploy marker must be published with the API. Smoke uses GET only and asserts health
`storageMode=preview`, `storageIdentity=verified`, and an account different from the reported
production account (production smoke requires `storageMode=production` and an account matching
that expected production identity). Terraform sets both expected account names as non-secret SWA
app settings. Health reports the resolved account name and identity, never a connection string or
key. Missing/invalid preview configuration or an account mismatch returns HTTP 503 from every API
HTTP function until Terraform is applied and the preview redeployed. Local Azurite without expected
account settings remains `storageIdentity=unverified`, which local smoke accepts.

`smoke.spec.ts` also performs anonymous GETs of `/version.json` and `/`: it requires JSON
content type, all five marker fields, `Cache-Control: no-store`, and a SHA matching the served
HTML's `app-version` meta. This check runs in the existing preview smoke selection and in
both local auth modes. The xunit `VersionMarkerTests` runs Node's script regressions covering
CI/local metadata, missing/empty starter tags, unchanged source HTML, auth enablement preserving
the anonymous route/fallback exclusion, and published service-worker behavior for network-first
navigations/static files, offline fallback, framework caching, lifecycle updates, and network-only
API/version requests.

First run on a machine needs the browser once: `cd tests && npx playwright install --with-deps chromium`.
