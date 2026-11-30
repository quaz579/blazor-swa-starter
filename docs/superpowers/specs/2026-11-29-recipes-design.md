# Recipes design for blazor-swa-starter

Date: 2026-11-29. Status: design for a builder; no product changes in this run.

## Intent and why

Ben wants an agent-first starter that people and the factory can use through the same recipe path (Q1, Q3).
The goal is fast, clear setup and fewer unused examples in finished apps.
This document is for the builder who will turn that goal into a plan.

**Reading key:** Ben decisions are limited to Q1–Q13 and Q15 in `/private/tmp/recipes-scripts/quotes.txt`.
Checked facts describe files read for this design, not new decisions.
Every new design choice below carries **proposal** inline.
Recorded mission control choices carry **mission control's call (not confirmed by Ben)**.
Silence after a summary is not treated as approval.

### Current state of the starter (checked in this clone)

- HEAD is `26a7c5f`, whose subject is `fix: open item writes and add a 14-day demo cleanup (#45)` (local Git history).
- The client is Blazor WebAssembly with a PWA service worker (`src/App.Web/App.Web.csproj`).
- The API uses the Functions isolated worker (`src/App.Api/App.Api.csproj`, `src/App.Api/Program.cs`).
- Terraform sets SWA to Free and creates main and preview storage accounts (`infrastructure/terraform/main.tf`).
- Core has no project references; API and Web each reference Core only (`src/App.Core/App.Core.csproj`, `src/App.Api/App.Api.csproj`, `src/App.Web/App.Web.csproj`).
- The Items model, API, page, client, seed, and tests still ship (`src/App.Core/Models/Item.cs`, `src/App.Api/Functions/ItemsFunction.cs`, `src/App.Web/Pages/Items.razor`, `src/App.Web/Services/ItemsApiClient.cs`, `src/App.Api/Seeding/ItemsSeedData.cs`, `tests/specs/items-create.spec.ts`).
- SWA has no authenticated Items write route rules (`src/App.Web/wwwroot/staticwebapp.config.json`).
- Items writes still require a POC session when POC auth is enabled; otherwise they are open (`src/App.Api/Functions/ItemsFunction.cs`). This is distinct from the removed SWA gate.
- POC auth code is in the base. Its seed list is empty, the client flag is false, and API enablement uses seed users or `POC_AUTH_ENABLED`, with explicit false overriding seeds (`src/App.Api/PocAuth/PocAuthSeed.g.cs`, `src/App.Api/PocAuth/PocAuthSettings.cs`, `src/App.Web/wwwroot/appsettings.json`).
- Blob JSON and versioned blob stores already share an implementation and registration (`src/App.Api/Storage/BlobJsonStore.cs`, `src/App.Api/Storage/ServiceCollectionExtensions.cs`).
- Field encryption already has a shared interface and API implementation (`src/App.Core/Security/IFieldProtector.cs`, `src/App.Api/Security/AesGcmFieldProtector.cs`).
- Startup seeding, readiness, reset, and an empty-seed fallback exist (`src/App.Api/Seeding/SeedService.cs`, `src/App.Api/Seeding/SeedContracts.cs`, `src/App.Api/Functions/SeedFunctions.cs`).
- Role contracts and their generated views have an update script (`agents/docs-curator.md`, `scripts/generate-agent-views.sh`, `AGENTS.md`).
- Cleanup is a scheduled GitHub Actions job gated to `quaz579/blazor-swa-starter`, with 14 days as the default retention; it is not an app timer (`.github/workflows/demo-item-cleanup.yml`, `scripts/demo-item-cleanup.mjs`).
- CI runs local E2E and selects `specs/smoke.spec.ts --grep @smoke` for deployed smoke (`.github/workflows/ci.yml`).
- No Postgres implementation or dependency was found in the source projects or Terraform (`src/App.Api/App.Api.csproj`, `src/App.Core/App.Core.csproj`, `src/App.Web/App.Web.csproj`, `src/App.Tests/App.Tests.csproj`, `infrastructure/terraform/`).
- The copied baseline marker is `v0.1.16` (`starter-version`).

### Source limits and mismatches (checked)

`README.md` still says deployed Items writes require SWA route auth; the route config no longer does.
`TESTING.md` discusses the API's opt-in POC gate, which still exists; that text must not be read as proof that the removed SWA gate remains.
**Proposal:** reconcile those descriptions when building, while preserving the distinction between the two gates.

`AGENTS.md` restricts extra Markdown docs; it does not state the old draft's numeric root cap or a `design/le/` rule.
This file is an explicit task exception. **Proposal:** amend that contract for recipe guides when implementing recipes.
The old draft was used for structure and ideas, not copied or treated as evidence.

The factory's `src/factory/preparation/platform_capabilities.py` pins `STARTER_TAG` to `v0.1.14`.
That is older than this clone's marker and HEAD. Its `docs/PRD.md` still lists the old gate as an open item.
**Proposal:** keep tag-specific facts separate during migration; do not assume old runs use this HEAD.

## Goals

- Ben: one recipe format for a person and the factory (Q3).
- Ben: separate recipe code, clear setup, and tests so agents can apply features with little guesswork (Q4, Q5).
- Ben: keep today's useful base; keep Items in the starter but make its removal clear in products (Q6, Q7).
- Ben: add Postgres and simple Google sign-in recipes (Q7), using the intake Google path by default (Q13).
- Ben: keep starter demo writes open when POC login is off (Q8).
- **Proposal:** make a fresh fork build and test before any recipe, and after each supported recipe is applied.
- **Proposal:** leave installed tests and a short record of chosen features after removing the unused catalog.

## Non-goals and anti-goals

- Ben: do not strip storage or the Items example out of the starter just to call it bare (Q7).
- Ben: no branch protection is needed for the starter for now (Q9).
- Ben: the open-source starter ships only PR previews plus one prod environment; dev-then-prod pipelines and the promotion strategy stay closed source, outside the starter (Q15, confirming Q12).
- **Proposal:** recipes change source at setup time; they are not runtime plugins.
- **Proposal:** do not keep unused recipe code in app source behind flags. Ben keeps POC auth in the base, opt-in and off unless enabled (Q15).
- **Proposal:** do not make recipes depend on Items, or leave sample tests as product requirements.
- **Proposal:** do not add extra recipes, hosting products, or production controls without a stated need.
- **Proposal:** do not promise automatic removal of arbitrary product edits. Provide a clear removal guide instead.

## Constraints

- Checked contract: preserve Core's one-way dependency boundary (`AGENTS.md`, project files).
- Checked contract: reuse `IFieldProtector`, `IVersionedBlobJsonStore<T>`, and registered `TimeProvider` (`AGENTS.md`).
- Checked contract: runtime mode comes from `AppEnvironment`, and business stores take part in seed/reset (`AGENTS.md`, `src/App.Api/AppEnvironment.cs`, `src/App.Api/Seeding/SeedService.cs`).
- Checked contract: deployed manual checks are limited to read-only smoke; full write tests use the local stack (`AGENTS.md`, `.github/workflows/ci.yml`).
- Checked contract: ports come from `scripts/ports.env`, with validated duplication in `swa-cli.config.json` (`AGENTS.md`).
- **Proposal:** keep these boundaries in recipe checks, and report any recipe that needs a change to them.
- **Proposal:** declare settings by name and purpose; keep real secrets out of the catalog and apply logs.
- **Proposal:** use the repo's existing tools where useful; the builder picks script language and exact tooling.
- **Proposal:** commands shown later describe a future interface. They do not exist yet and were not run as working recipe commands.

## Approaches

Q5, 2026-11-29: the option labels and texts below are copied verbatim from the quote input.

| Option | Exact option text | Status |
|---|---|---|
| A: folder + apply script (Recommended) | `recipes/<name>/ holds files, a wiring script, RECIPE.md and tests. One command applies it; CI applies each recipe to a fresh base on every PR.` | Chosen by Ben |
| B: git patch per recipe | `Each recipe is a patch or branch applied with git. Simple to start, but patches break whenever the base changes.` | Other option offered; not selected |
| C: dotnet new options | `Template flags chosen at creation. Clean for C#, weak for workflows and Terraform, can't add recipes later.` | Other option offered; not selected |

**Proposal:** implement A because it serves both callers and can cover app code, workflows, and Terraform.
The tradeoff is maintaining a small wiring API and proving it against the current base.
**Proposal:** treat B and C's limits as the tradeoffs offered to Ben, not measured results from this run.

## Decisions as Ben made them

All quotes in this section come only from the quote input. Dates are 2026-11-29.
Q6's notes override its option text about moving existing base features into recipes.

### Purpose and shared use

Q1, 2026-11-29 — Ben's comment:

> Yes I’m ok with removing it.  And we should have a proven way to do PocAuth but this is a bigger conversation as I’d like to turn the starter site into more of a “recipes” project that starts from the beginning but with clear classes/things that can be added (or should be removed if not using them) when forking this repo.  I think that will help as both a better open source project for others and improve the results of the factory runs.  We need to further flesh this out.

Q3, 2026-11-29 — selected answer:

> Both, same mechanism (Recommended)

Q3, 2026-11-29 — Ben's notes:

> This repo should be agent-first.  I want it to be designed so agents can fork it and easily understand how to use it to get rapidly started.  It must be very explicit that there is stuff in there that should only be used if needed and if is not needed how to prevent it from confusing agents as the project grows.  Does that make sense?

Q4, 2026-11-29 — selected answer:

> Never in the app (Recommended)

Q4, 2026-11-29 — Ben's notes:

> It should live separate but very VERY explicit how to get those recipes working with the app and it should be tested.  We should make it almost mechanical how eassy it is for an agent to rapidly get those features up and running.

Q5, 2026-11-29 — selected answer:

> A: folder + apply script (Recommended)

### Base, Items, and auth scope

Q6, 2026-11-29 — selected answer, with the notes below overriding the offered scope:

> Bare runnable shell (Recommended)

Q6, 2026-11-29 — Ben's notes:

> We basically already have this.  The only problem is we’ve got adding items behind login I never asked for for some reason and the agents have not been good about removing that example page on some factory runs.

Q7, 2026-11-29 — Ben's answer:

> no what is in the starter today is basically the bare minimum, do not pull that out except the type of auth that somehow got in here (I never got an answer as to how that happened btw and I still want one).  I don’t want items moved out, I just want items to be more explicit as something that needs to be removed so agents don’t leave it hanging around.  Nobody will fork this with zero crud needs and that’s a very simple use of that.
>
> Postgres should be a recipe.
> There should also be a recipe for simple google auth (which we have used on the against the spread site as well as the front end site for intake)

Q8, 2026-11-29 — selected answer:

> Open everywhere

Q8, 2026-11-29 — Ben's notes:

> its a starter site!  Of course it should be open!
>
> We may need to add some automatic cleanup of the items older than 2 weeks to the starter site demo url just so it doesn’t wind up with tons of junk data.  I still want you to explain to me how this ever got into that site.

Q2, 2026-11-29 — Ben's message, recorded as context for the rejected gate:

> I never asked the for that method of sign in ever and that seems like a giant bug in the starter site.  When the hell did that un-scoped feature get into here?
>
> I am able to add an item at that address now but having to give access via github/microsoft is a massive miss that I never asked for.  How did this happen?

### Demo scope and production extension point

Q9, 2026-11-29 — Ben's message:

> I only want the timer on the blazor-swa-starter site.  Don't worry about the nfr repo as that is going to be short lived.
>
> Also I am fine with no branch protection right now to the blazor-swa-starter site.  I'm the only one with permission and pr's kind of feel like a waste of time right now
>
> Some other recipes we could add could be the infrastructure changes to make this mor like a production site with the nfr site.

Q10, 2026-11-29 — Ben's message:

> hang on, is dev not getting deployed from main as well?  If not that's a huge miss.
>
> environments should be
> ephemeral for pr's -> main deploys to dev -> automation runs against dev -> automatic deploy of same artifact to prod

Q11, 2026-11-29 — Ben's message:

> Yes we should build the workflow I've described.  We're already pretty close but make sure that their is at least a light playwright test proving the site works (against dev) and the same artifact gets deployed against prod.  The agent should know it is NOT done until it has an agent prove everything is actually working end to end in a browser in both dev and prod.

Q12, 2026-11-29 — Ben's message:

> yes and blazor-swa-starter doesn't necessarily need a dev and prod.  pr environments and prod is fine for that.

### Google default

Q13, 2026-11-29, saved 9:05 PM EST — selected answer:

> factory-intake way (Free, no secret)

Q13, 2026-11-29 — selected option text:

> factory-intake uses Google's sign-in button and checks the token in our API (works on the Free plan, no secret).

### Resolved scope and policy

Q15, 2026-11-29 — POC auth placement, selected answer:

> Base, opt-in (Recommended)

Q15, 2026-11-29 — Google recipe account policy, selected answer:

> One Workspace domain (Recommended)

Q15, 2026-11-29 — Prod infra, selected answer:

> I want to be able to setup the prod infra the way we have but the pipelines and the promotion strategy should stay closed source.  the starter site should always just be pr previews and a prod environment

Q15, 2026-11-29 — Items, selected answer:

> Marker and docs only

## The design

### Base and catalog boundary

Ben keeps the existing base and Items (Q7); separate optional recipes serve humans and agents (Q3–Q5).
**Proposal:** keep the current building blocks and PWA behavior unless a recipe has an explicit reason to change them.
**Proposal:** put new optional features outside the app until applied, then copy their code and tests into normal product paths.
**Proposal:** cleanup removes the unused catalog only after selection and checks; installed features must not read files from it at runtime.
Ben decided POC auth stays in the base, opt-in and off unless enabled; it is not a recipe (Q15).

### Recipe contract and folder layout

The folder, wiring script, `RECIPE.md`, tests, one-command apply, and fresh-base PR checks are Ben's selected Q5 shape.
**Proposal:** the exact names and added metadata below make that shape inspectable by both callers.

```text
recipes/                          proposed separate catalog
  README.md                       proposed index and selection guide
  <name>/
    RECIPE.md                     Ben's guide; proposed contents below
    recipe.json                   proposed machine-readable contract
    apply.sh                      proposed name for Ben's wiring script
    check.sh                      proposed read-only wiring check
    files/                        proposed files mapped to product paths
    tests/                        Ben's tests; proposed copy-on-apply layout
scripts/recipe                    proposed common entry point
.recipes/applied.json              proposed installed-feature record
```

**Proposal:** each guide states when to use the recipe, what it adds, dependencies, conflicts, settings,
plan needs, local setup, exact proof steps, and how to remove or replace the feature later.
**Proposal:** metadata holds a stable ID, recipe version, supported starter versions, dependencies,
conflicts, owned paths, changed shared files, and required setting names.
**Proposal:** the installed record holds IDs, versions, starter provenance, and proof results, not secrets.
**Proposal:** guides and checks must work after Items is removed; catalog source is excluded from app build and publish inputs.

### Apply, check, and test shape

**Proposal:** use `scripts/recipe list`, `show <name>`, `apply <name>`, and `check <name>` as the common interface.
**Proposal:** apply takes explicit inputs, makes no prompts, and emits a change list plus remaining setup steps.
**Proposal:** preflight rejects unknown recipes, unsupported bases, conflicts, and missing inputs before edits.
**Proposal:** stage changes first, then apply them; drift in a shared file gives a clear error rather than a guessed rewrite.
**Proposal:** apply twice produces no further source diff. A failed apply must leave a clear recovery path.
**Proposal:** choose stable wiring points or parsed edits; do not make broad regex rewrites the public recipe contract.
**Proposal:** check is read-only and returns nonzero for incomplete wiring, missing settings declarations, or wrong versions.
**Proposal:** check distinguishes source setup from live readiness; source success alone never claims a deployed recipe works.

Ben's Q5 choice requires CI to apply each recipe to a fresh base on every PR.
**Proposal:** keep a no-recipe base job and add these recipe checks:

| Proposed proof | Proposed pass condition |
|---|---|
| Apply and repeat | First apply succeeds; second leaves the same tree |
| Check | Installed code and declared settings match the contract |
| Unit and component | Tests cover each touched layer using the repo's naming rules |
| Local E2E | Feature works through the local SWA stack; teardown runs on failure too |
| Bad input and drift | Missing anchors, conflicts, and unsupported versions fail clearly |
| Catalog removal | Installed feature still builds and tests without the catalog |
| Items removal | Recipe works before and after the sample is retired |
| Supported combinations | Declared combinations work; unsupported ones fail before edits |

**Proposal:** the builder picks the supported combination set rather than claiming all combinations work.
**Proposal:** infrastructure proof separates validation/plan from an authorized real deploy; PR recipe apply does not itself provision Azure.
**Proposal:** keep deployed manual smoke read-only under the existing starter contract.

### How agents find recipes and stop seeing unused code

**Proposal:** add one entry in `AGENTS.md` and one human entry in `README.md` pointing to the catalog index.
**Proposal:** the index distinguishes base features, unapplied recipes, installed features, and example code.
**Proposal:** tell agents to read the chosen guide and run apply instead of copying files by hand.
**Proposal:** keep applied feature notes and tests in the product before deleting the catalog.
**Proposal:** cleanup verifies no build, runtime, test, or guide link still needs the removed catalog.
**Proposal:** record that later additions require the matching catalog version; cleanup does not silently fetch current upstream code.

### How Items gets marked and removed

Ben keeps Items in the starter but wants agents to remove it from products (Q7).
Ben chose an `EXAMPLE` marker plus docs only, with no failing check (Q15).
**Proposal:** maintain one sample inventory with removable files and edits to shared files.
**Proposal:** removal covers models, validation, API, page, client, navigation, registrations, seed fixtures,
sample tests, and demo cleanup files; it preserves shared storage, encryption, seed/reset, and health code.
**Proposal:** use a `scripts/remove-example items` command with a preview of edits; document leftover sample references to review, without a failing check for retained Items.
**Proposal:** update `tests/seed-manifest.json` to match the resulting seed and registered stores.
**Proposal:** test removal on a fresh base and on supported recipe combinations, then prove build and local E2E.
The existing cleanup is already repository-gated GitHub Actions. **Proposal:** keep that mechanism; do not add an app timer.

### Recipe scope and base auth

| Feature | Decision or checked state | Design boundary |
|---|---|---|
| Postgres | Ben says it should be a recipe (Q7); absent today | **Proposal:** add data access and tests with declared local and deployment needs; builder chooses hosting and migration details |
| Google sign-in | Ben picked the intake path (Q13) and one allowed Workspace domain set in config (Q15) | **Proposal:** package its GIS button and API token checks for this base, enforcing that domain |
| POC auth | Ben keeps it in the base, opt-in and off unless enabled (Q15) | Existing base feature; Ben decided to drop POC login from the first-recipe list |
| Prod infrastructure extension point | Ben wants prod infra setup like starter-nfr, with pipelines and promotion strategy closed source (Q15) | **Proposal:** provide a documented, tested way for closed-source pipelines to set up prod infra without forking the base; this replaces the prod-infra recipe |

Checked Google sources under `/Users/Ben.Grossman/Code/software-factory/intake/`:
`src/App.Web/wwwroot/index.html` loads GIS; `src/App.Web/Components/GoogleSignIn.razor` and
`src/App.Web/wwwroot/js/google-signin.js` render the button and receive its credential.
`src/App.Api/Auth/GoogleIdTokenVerifier.cs` checks signature, issuer, audience, lifetime,
verified email, and a configured Workspace domain. Terraform sets Free in `infrastructure/terraform/main.tf`;
`infrastructure/terraform/variables.tf` documents the public client ID and no client-secret use.
These are checked source facts, not proof of a live sign-in in this run.

Checked comparison: `/Users/Ben.Grossman/Code/against-the-spread-v2/src/AgainstTheSpread.Web/wwwroot/staticwebapp.config.json`
uses a custom Google OIDC provider with `GOOGLE_CLIENT_SECRET` and `/.auth/login/google`.
Its `infrastructure/terraform/prod.tfvars` still says Free; a claim that this checkout proves a working Standard deployment is unverified.
**Proposal:** follow Q13's intake default, not that custom-provider config.
Ben chose one allowed Workspace domain set in config, the factory-intake way (Q15).
**Proposal:** require that domain in the recipe inputs and test allowed and rejected domains.
**Proposal:** test rejected tokens and authorization as well as the button; browser token display is not server authorization.

**Proposal:** a base guide configures POC users and enables existing code; factory setup replaces its seed/flag patching with that same entry point.
**Proposal:** keep POC auth independent of Postgres; today's POC auth uses Table Storage (`src/App.Api/PocAuth/TablePocAuthStore.cs`).

Ben's earlier Q10–Q11 flow describes dev testing and promotion of the same artifact to prod, with browser proof.
Q15 settles the boundary: those pipelines and the promotion strategy stay closed source, outside the starter.
The open-source starter ships only PR previews plus one prod environment.

Checked infrastructure sources: this starter's `infrastructure/terraform/main.tf` creates a Free SWA,
main and preview storage, and telemetry. `variables.tf` declares inputs, `outputs.tf` exposes resource names,
the site URL, and sensitive deployment values, and `github.tf` writes the deployment token to a repository secret.
These files do not establish a supported external prod setup interface today.

The allowed `/Users/Ben.Grossman/factory-ops/starter-nfr/` directory contains operational files and a nested checkout
at `pool-untaint/repo/`, not a top-level `infrastructure/` directory.
In that checkout, `infrastructure/terraform/main.tf` declares a Standard SWA and network and Postgres modules;
`infrastructure/terraform/modules/swa-frontend/main.tf` separately defines a Standard SWA with a Function App registration.
These are checked file contents, not proof of which configuration is live or a requirement to copy both shapes.

**Proposal:** expose documented inputs, outputs, and supported integration points so closed-source pipelines can
set up prod infra the starter-nfr way without forking the base. Keep their workflow code and promotion strategy outside the starter.
**Proposal:** test this extension point against the base and an external caller fixture, including declared settings,
compatibility failures, and infrastructure validation/plan; use an authorized deploy for live proof.
**Proposal:** the builder verifies the intended starter-nfr configuration and chooses the interface, resource ownership,
state boundaries, deployment handoff, and compatibility rules. This design does not select a topology or pipeline implementation.

### Factory migration

Checked factory paths below are relative to `/Users/Ben.Grossman/Code/software-factory/`.
`src/factory/stage/provision.py` clones the configured starter tag and can retire Items before baseline.
`src/factory/stage/starter_retirement.py` uses path lists, exact shared-file edits, regex matches,
and tag gates for retirement and deeper residue cleanup.
`src/factory/stage/overlay.py` applies/checks the factory design overlay and can remove the exact SWA Items auth route rules.
That route removal is a no-op when the rules are absent; it is not the API's POC session guard.
`src/factory/stage/poc_auth_files.py` generates fixture/helper/seed/test files, installs them,
enables the client flag, and removes routes with `allowedRoles` through its current enable path.
Its route removal is broader than the starter's `scripts/enable-poc-auth.mjs`, which preserves the reset deny rule.

Prepare's `src/factory/preparation/platform_capabilities.py` maps PostgreSQL and other database names to Table Storage / Blob JSON.
Identity defaults to POC username/password mapping; provider sign-in aliases, including Google, are tracked separately.
Its provider detection/leak checks mean a Google recipe cannot be enabled by changing only a provisioning script.
The factory PRD describes provisioning policy gates and bounded resource choices (`docs/PRD.md`, sections 4–5).

**Proposal:** migrate by starter capability/version, keeping the old patch path for pinned older tags.
**Proposal:** for new recipe-capable tags, Prepare emits validated recipe IDs and inputs with the plan.
**Proposal:** Postgres requires a new supported capability path instead of silent Table/Blob substitution,
plus matching provisioning policy, local test setup, and teardown handling for the chosen host.
**Proposal:** Google requires a supported provider path, matching compatibility checks, client-ID/origin setup,
and proof rules instead of treating real provider sign-in as an unwanted POC-auth leak.
**Proposal:** apply selected recipes before planning/applying recipe-dependent infrastructure and before the relevant baseline checks.
**Proposal:** use the starter's sample-removal command in place of factory-owned Items path lists on new tags.
**Proposal:** route POC setup through the base guide and existing opt-in enable path, following Ben's Q15 placement decision.
**Proposal:** retain unrelated factory design and CI wiring as separate steps until each has a tested replacement.
**Proposal:** record applied recipe versions and check results in run evidence; test old pins and new tags side by side.
**Proposal:** never fall back to legacy patching after a new recipe apply fails; stop with the failure evidence.

## What is left to the builder

Each item is a **proposal** for builder-owned detail, not a hidden Ben decision.

- **Proposal:** choose the script language, metadata schema, exit codes, inputs, and installed-record format.
- **Proposal:** choose shared-file wiring points, preflight checks, staging, recovery, and version compatibility rules.
- **Proposal:** define catalog cleanup and later re-entry, including durable guide content and applied-record ownership.
- **Proposal:** map the full Items inventory, shared-file edits, fixtures, `EXAMPLE` marker, and removal docs; add no failing guard or product-transition trigger.
- **Proposal:** choose Postgres libraries, host, local setup, migrations, credentials, costs, reset behavior, and deployment proof; no host is selected here.
- **Proposal:** adapt intake Google code to current projects and runtime pins; define tests for token and key failures, sign-out, and API access.
- **Proposal:** choose configuration names and claim-to-role rules for Ben's one allowed Workspace domain policy.
- **Proposal:** map the base POC API/UI/storage/tests/settings boundary and document its opt-in setup, off unless enabled.
- **Proposal:** choose and test the prod infrastructure extension interface after verifying the intended starter-nfr configuration; leave dev-then-prod pipelines and promotion strategy closed source, outside the starter.
- **Proposal:** choose the first supported recipe combinations and affordable CI proof tiers, preserving local/deployed test limits.
- **Proposal:** choose the new release tag, factory version gates, capability schema changes, migration fixtures, and old-path retirement criteria.
- **Proposal:** reconcile stale gate docs and permit recipe guides in `AGENTS.md`; regenerate agent views if role contracts change.

## Open questions for Ben

None at this time.

Q14 is Ben's separate open request to explain how the sign-in gate got in; it is outside this design.
