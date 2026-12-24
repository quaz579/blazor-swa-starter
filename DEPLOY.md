# Deploy

## Provisioning a fresh clone

```sh
gh repo create <owner>/<repo> --public --source=.
cd infrastructure/terraform
export ARM_SUBSCRIPTION_ID=$(az account show --query id -o tsv)
export GITHUB_TOKEN=$(gh auth token)
terraform init
terraform apply
git push -u origin main
```

`az` and `gh` must already be logged in — a cold agent typically has both authenticated but
neither environment variable set. `terraform apply` needs `ARM_SUBSCRIPTION_ID` to resolve the
`azurerm` provider — `variables.tf` defaults `subscription_id` to `null` and falls back to that
environment variable; this repo's own `terraform.tfvars` omits the line entirely and relies on
the export — and `GITHUB_TOKEN` with `repo` scope so the `github` provider can write the Actions
secret in `github.tf`.

Copy `infrastructure/terraform/terraform.tfvars.example` to `terraform.tfvars`, delete or fill in
the placeholder `subscription_id` line, and set your own values. This repo's own deployment used:

```hcl
project_name      = "swastarter"
github_owner      = "quaz579"
github_repository = "blazor-swa-starter"
location          = "eastus2"
swa_location      = "centralus"
```

`app_environment` sets the runtime `APP_ENVIRONMENT` app setting. It defaults to
`"development"` and accepts exactly `"development"` or `"production"`; the factory sets
`app_environment = "production"` when provisioning products. It is separate from `environment`,
which only names resources. Products read runtime mode through `AppEnvironment` as described
in `AGENTS.md`.

`location` keeps the resource group, storage, and telemetry in East US 2; `swa_location`
independently selects Central US for the SWA and its managed Functions API. Changing the
SWA region replaces the SWA, changes its randomly generated hostname and deployment token,
and removes its deployments and preview environments. Storage stays in East US 2 and keeps
its data; the API continues using the same storage connection string across regions.

For the existing starter, Ben applies from the authoritative state directory after reviewing
`tofu plan -var='swa_location=centralus'` (keep `location=eastus2`):

```sh
ARM_SUBSCRIPTION_ID=$(az account show --query id -o tsv) \
GITHUB_TOKEN=$(gh auth token --user quaz579) tofu apply -var='swa_location=centralus'
```

The regional change is **not applied by this PR**. After Ben applies, verify that `github.tf`
updated `AZURE_STATIC_WEB_APPS_API_TOKEN` to the replacement SWA's token, then retry the PR 2
deploy. Read `tofu output -raw static_web_app_url` for the new URL, update external consumers
and any explicit `allowed_origins`, redeploy production, and recreate needed PR previews.
Restore any settings, custom domains, linked backends, or role invitations added outside IaC
before relying on them; existing auth sessions and preview URLs cannot carry over.

The Terraform commands in this doc were exercised through OpenTofu (`.terraform.lock.hcl`
is committed with checksums for Linux AMD64 and macOS ARM64/AMD64 and records
`registry.opentofu.org` provider sources); `versions.tf` requires Terraform/OpenTofu
`>= 1.5.0`.

**`terraform.tfstate` holds the Static Web Apps deployment token in plaintext** (it's the
resource's `api_key` attribute) — this is why `*.tfstate*` is gitignored from the first commit,
and why `terraform.tfstate` must never be committed or pasted anywhere.

### The ordering wrinkle

Terraform cannot create the GitHub repository it will live in before that repo exists, and it
cannot write the `AZURE_STATIC_WEB_APPS_API_TOKEN` secret before it runs. Push to `main` (for
example via `gh repo create ... --push`, or any push before `terraform apply` has completed) and
CI's first run is red at the `deploy` step by construction — the secret doesn't exist yet.
`ci.yml` has `workflow_dispatch` enabled for exactly this: re-run the failed workflow from the
Actions tab once `apply` finishes, or just push again. The sequence above — create the repo
without pushing, run `terraform apply` to completion, push only afterward — avoids the red run
entirely.

## Production field encryption settings

The API may start with fieldEncryptionMode=not-configured so products that do not encrypt fields
keep deploying. Before a product calls IFieldProtector in production or a PR preview, generate a
key with openssl rand -base64 32 and set these server-side application settings on the Static Web
App:

| Setting | Example |
|---|---|
| FIELD_ENCRYPTION_ACTIVE_KEY_ID | k2026 |
| FIELD_ENCRYPTION_KEYS__k2026 | The generated base64 value |

Set them in Azure Static Web App application settings or an approved secret manager. Configure
each deployed environment that reads the data, including preview environments when they read
encrypted preview data. Terraform does not manage these encryption keys in this pass. Never put
key material in the repository, Terraform variables, CI logs, or WebAssembly app settings. For
rotation, retain old key IDs while their ciphertext remains; see
[src/App.Api/Security/README.md](src/App.Api/Security/README.md).

## CI/CD

Every push to `main` and every pull request runs `.github/workflows/ci.yml`: `build-test`
(restore/build/`dotnet test`) → `e2e` (`scripts/start-e2e.sh`, the full Playwright suite,
`scripts/stop-e2e.sh`) → `deploy` (`Azure/static-web-apps-deploy@v1`, reading the
`AZURE_STATIC_WEB_APPS_API_TOKEN` secret Terraform wrote) → `smoke-preview` on pull requests
only, which waits for the preview URL to respond and then runs
`cd tests && npx playwright test specs/smoke.spec.ts --grep @smoke` against it.
Each job depends on the previous one (`needs:`), so unit and E2E failures
block a deploy.

### PR previews

A pull request gets its own Static Web Apps preview slot, deployed by the same `deploy` job.
Previews inherit `APP_ENVIRONMENT=production`, but a generated, gitignored
`src/App.Api/storage-mode.json` selects `PREVIEW_STORAGE_CONNECTION_STRING` for all blobs and
tables, including POC auth users and sessions. Terraform provisions a separate shared preview
StorageV2 Standard/LRS account and private `app-data` container, with no CORS or lifecycle policy.
Previews are disposable and share data with other PRs; production storage is separate.
Terraform also supplies the non-secret `PRODUCTION_STORAGE_ACCOUNT_NAME` and
`PREVIEW_STORAGE_ACCOUNT_NAME` settings. The API checks the resolved account against the selected
mode and returns HTTP 503 with a safe JSON error for missing/empty preview settings, malformed or
unknown markers, invalid connection strings, and account identity mismatches. It never falls back
to production from preview mode. No marker preserves production connection resolution. Main
deploys reject any marker in API source/build/publish artifacts. Health reports `storageMode`,
`storageAccount`, and `storageIdentity`; it reports `productionStorageAccount` for deployed identity
checks. Local Azurite without either expected-name setting reports `storageIdentity=unverified`.

`.github/workflows/infra.yml` applies on a qualifying main push after merge (when
`STARTER_INFRA_CI=true`); PRs only plan, and there is no workflow-dispatch trigger.
Before the preview account and setting are applied, preview smoke is expected to fail closed.
To unblock a PR before merge, the operator applies that PR's Terraform with the existing
starter backend, repository variables, and their own login; agents never apply it.
While the PR remains open, rerun its CI including deploy so the preview inherits the settings.
If an existing preview retains stale inherited settings, recreate it through the normal PR
close/reopen lifecycle before rerunning CI. Smoke must then report `storageMode=preview`.
Deployed preview and production smoke both require `storageIdentity=verified`; production smoke
requires `storageMode=production`, while preview smoke requires `storageMode=preview` and checks
that the resolved account differs from `productionStorageAccount`.
Only GET-only `tests/specs/smoke.spec.ts --grep @smoke` is eligible for deployed smoke; never
run the full suite or manual writes against previews/live. Closing the PR tears down its slot;
the shared preview account remains. Extra storage costs about $0.01–0.05/month per product
at the design's small-preview workload; no data migration is needed.

## Write auth

The Items sample's write gate is the API's opt-in POC auth scaffold. When enabled, `POST` and
`DELETE` `/api/items` require a POC session; anonymous writes receive 401 and the page keeps the
item list visible with a plain sign-in message. The Static Web App config leaves these routes
available to the API. POC auth remains disabled by default, so the starter's local sample writes
remain anonymous unless the opt-in setup is run.

## Demo item cleanup

The daily `Demo item cleanup` workflow removes items older than 14 days through the demo's public
anonymous API. It runs only in `quaz579/blazor-swa-starter`, skips items with a missing or invalid
`CreatedAt`, and stops working if POC auth is enabled on the demo. Manual runs can choose a
retention period and enable dry-run mode.

Set repository variable `DEMO_SITE_URL` to the demo's HTTPS URL without a trailing slash with
`gh variable set DEMO_SITE_URL --repo quaz579/blazor-swa-starter --body 'https://<hostname>'`.
Optional `DEMO_ITEM_RETENTION_DAYS` sets the scheduled retention period; it defaults to 14 days.

## Infrastructure CI

`.github/workflows/infra.yml` (`Infra`) plans same-repo PRs targeting `main` and applies pushes
to `main`, path-filtered to `infrastructure/terraform/**` and the workflow. Every job requires
`github.repository == 'quaz579/blazor-swa-starter'` and `STARTER_INFRA_CI=true`, keeping template
copies inert. Missing required variables fail explicitly after gating. `STARTER_INFRA_STATE_RG` defaults to
`rg-swastarter-dev`; both jobs reject any other value. Fork/Dependabot PRs
are skipped; the trigger is `pull_request`, never `pull_request_target` or `workflow_run`.
Each job grants `contents: read` and `id-token: write`; only plan grants `pull-requests: write`.
Actions are SHA-pinned, jobs have timeouts, plans cancel per PR, and applies serialize without
cancellation. Before planning, apply checks the remote `main` tip against the push SHA and
refuses stale runs, including reruns of older pushes.

Two Azure OIDC identities replace stored credentials. Apply trusts exactly
`repo:quaz579/blazor-swa-starter:ref:refs/heads/main`, so credentials need no GitHub Environment.
Provider registration is disabled; plan uses `-lock=false`, apply uses backend blob lease locking.
Same-repo writers can execute PR code with the key-reading plan identity: trust collaborators
and protect main. Fork PRs receive no OIDC token or secrets from this workflow.
Use CODEOWNERS / required review on `.github/workflows` and keep the plan role read-only.

Deletes/replacements **fail the PR check and refuse apply**, reporting **destructive: needs
manual apply** with addresses/actions in the summary and upserted `<!-- starter-infra-plan -->`
PR comment. Review and run `tofu apply` with your own login; failures use summaries/checks,
not issues. Hard refusal needs no extra setup; a solo-owner `infra-destructive` Environment
is self-approvable, while subject trust already pins credentials to main. Requiring `Infra plan`
therefore means legitimate destructive PRs need an owner bypass to merge.

Main plans fresh against current state: PR plans are advisory. Reports include SHA-256 of
sorted `address:actions` lines for comparison (not an attribute-value attestation). The guard
and applying that job's exact saved `tfplan` enforce safety. Both the plan and apply jobs plan with
`-exclude=github_actions_secret.swa_deploy_token` because neither has a GitHub provider token;
apply then uses that saved plan. **When the SWA is replaced, `AZURE_STATIC_WEB_APPS_API_TOKEN`
refreshes only via a manual apply without exclusion.** Plan output is captured to a runner file;
PR failures print only a generic message and step name, while main failures show the last 40
diagnostic lines with GUIDs redacted. Comments/summaries expose only addresses/actions. No plan
artifacts are uploaded. `if: always()` deletes plans, JSON, logs and `.terraform`; redacted
tails can still contain other sensitive error details.

Run these blocks in order in one Bash terminal with az and gh already logged in as the owner,
from the authoritative checkout. These owner commands have not been executed by the implementation
agent: Azure/GitHub writes and state migration require the owner's login and real state.
`~/.starter-infra-ci.env` contains names and IDs only. Complete PR #18's manual apply before step 1;
the app RG must already exist and resource providers must already be registered. Keep CI disabled
until step 6. Do not use the generic `infrastructure/terraform/bootstrap` module for this procedure:
this state account is created outside Terraform and must never be imported into either stack.

**1. needs owner login — state account and protection**

```bash
set -euo pipefail
if [ ! -f "$HOME/.starter-infra-ci.env" ]; then
  umask 077
  suffix=$(openssl rand -hex 3)
  cat > "$HOME/.starter-infra-ci.env" <<EOF
SUB=$(az account show --query id -o tsv)
TENANT=$(az account show --query tenantId -o tsv)
FRG=rg-swastarter-dev
SRG=rg-swastarter-dev
SA=ststartertfstate${suffix}
LOC=eastus2
REPO=quaz579/blazor-swa-starter
EOF
fi
source "$HOME/.starter-infra-ci.env"
test "$FRG" = rg-swastarter-dev
SRG="$FRG"
az account set --subscription "$SUB"
az group show -n "$SRG" --query id -o tsv >/dev/null
az storage account create -n "$SA" -g "$SRG" -l "$LOC" --sku Standard_LRS --kind StorageV2 --min-tls-version TLS1_2 --allow-blob-public-access false --allow-shared-key-access false --https-only true -o none
az storage account blob-service-properties update -n "$SA" -g "$SRG" --enable-versioning true --enable-delete-retention true --delete-retention-days 30 --enable-container-delete-retention true --container-delete-retention-days 30 -o none
az storage container-rm create --storage-account "$SA" -g "$SRG" -n tfstate -o none
STATE_ID=$(az storage account show -n "$SA" -g "$SRG" --query id -o tsv)
OWNER_ID=$(az ad signed-in-user show --query id -o tsv)
az role assignment create --assignee-object-id "$OWNER_ID" --assignee-principal-type User --role 'Storage Blob Data Owner' --scope "$STATE_ID" -o none
az lock show -n starter-tfstate-nodelete -g "$SRG" --resource-name "$SA" --resource-type Microsoft.Storage/storageAccounts -o none 2>/dev/null || az lock create -n starter-tfstate-nodelete --lock-type CanNotDelete -g "$SRG" --resource-name "$SA" --resource-type Microsoft.Storage/storageAccounts -o none
```

The backend uses native blob lease locking over Azure AD auth; no shared key is required.
Wait for RBAC propagation before migration; rerun a failed operation only after checking its result.

**2. needs owner login — two managed identities and federated credentials**

```bash
source "$HOME/.starter-infra-ci.env"
az identity create -g "$SRG" -n id-starter-infra-plan -o none
az identity create -g "$SRG" -n id-starter-infra-apply -o none
az identity federated-credential show -g "$SRG" --identity-name id-starter-infra-plan -n github-pr -o none 2>/dev/null || az identity federated-credential create -g "$SRG" --identity-name id-starter-infra-plan -n github-pr --issuer https://token.actions.githubusercontent.com --subject 'repo:quaz579/blazor-swa-starter:pull_request' --audiences api://AzureADTokenExchange -o none
az identity federated-credential show -g "$SRG" --identity-name id-starter-infra-apply -n github-main -o none 2>/dev/null || az identity federated-credential create -g "$SRG" --identity-name id-starter-infra-apply -n github-main --issuer https://token.actions.githubusercontent.com --subject 'repo:quaz579/blazor-swa-starter:ref:refs/heads/main' --audiences api://AzureADTokenExchange -o none
PLAN_ID=$(az identity show -g "$SRG" -n id-starter-infra-plan --query clientId -o tsv)
PLAN_PID=$(az identity show -g "$SRG" -n id-starter-infra-plan --query principalId -o tsv)
APPLY_ID=$(az identity show -g "$SRG" -n id-starter-infra-apply --query clientId -o tsv)
APPLY_PID=$(az identity show -g "$SRG" -n id-starter-infra-apply --query principalId -o tsv)
umask 077
for variable in SUB TENANT FRG SRG SA LOC REPO PLAN_ID PLAN_PID APPLY_ID APPLY_PID; do
  printf '%s=%q\n' "$variable" "${!variable}"
done > "$HOME/.starter-infra-ci.env"
```

No GitHub Environment is required: the apply credential's exact subject trusts main only.
Anyone with repository write access can execute code with the plan identity through a same-repo PR.
That identity can read keys; keep collaborators trusted and protect main. Fork PRs receive no CI OIDC token or secrets.

**3. needs owner login — plan RBAC**

```bash
source "$HOME/.starter-infra-ci.env"
FRG_ID="/subscriptions/$SUB/resourceGroups/$FRG"
STATE_C="$(az storage account show -n "$SA" -g "$SRG" --query id -o tsv)/blobServices/default/containers/tfstate"
role_file=$(mktemp)
cat > "$role_file" <<EOF
{"Name":"Starter Infra Plan Secret Reader","IsCustom":true,"Description":"Read secret values required by azurerm refresh in the starter RG.","Actions":["Microsoft.Storage/storageAccounts/listKeys/action","Microsoft.Web/staticSites/listSecrets/action","Microsoft.Web/staticSites/listAppSettings/action","Microsoft.OperationalInsights/workspaces/sharedKeys/action"],"NotActions":[],"AssignableScopes":["$FRG_ID"]}
EOF
if [ "$(az role definition list --name 'Starter Infra Plan Secret Reader' --query 'length(@)' -o tsv)" = 0 ]; then
  az role definition create --role-definition "@$role_file" -o none
else
  az role definition update --role-definition "@$role_file" -o none
fi
rm -f "$role_file"
az role assignment create --assignee-object-id "$PLAN_PID" --assignee-principal-type ServicePrincipal --role Reader --scope "$FRG_ID" -o none
az role assignment create --assignee-object-id "$PLAN_PID" --assignee-principal-type ServicePrincipal --role 'Starter Infra Plan Secret Reader' --scope "$FRG_ID" -o none
az role assignment create --assignee-object-id "$PLAN_PID" --assignee-principal-type ServicePrincipal --role 'Storage Blob Data Reader' --scope "$STATE_C" -o none
```

Validate the RG-scoped role against the installed provider during the first real plan. If refresh
fails, diagnose the denied operation and add only its specific missing read action to this custom
role at RG scope, never subscription scope. Keep all assignments within `rg-swastarter-dev`.

UNVERIFIED: azurerm_static_web_app refresh is expected to call listAppSettings as well as listSecrets;
both actions are included. Application Insights component GET is expected to return its instrumentation
key and connection string, so no additional list action is included. These refresh permissions still
need verification in the first authenticated plan.

**4. needs owner login — apply RBAC**

The app RG must already exist: it was created by the owner's manual apply, not by CI bootstrap.

```bash
source "$HOME/.starter-infra-ci.env"
az group show -n "$FRG" --query id -o tsv >/dev/null
FRG_ID="/subscriptions/$SUB/resourceGroups/$FRG"
STATE_C="$(az storage account show -n "$SA" -g "$SRG" --query id -o tsv)/blobServices/default/containers/tfstate"
az role assignment create --assignee-object-id "$APPLY_PID" --assignee-principal-type ServicePrincipal --role Contributor --scope "$FRG_ID" -o none
az role assignment create --assignee-object-id "$APPLY_PID" --assignee-principal-type ServicePrincipal --role 'Storage Blob Data Contributor' --scope "$STATE_C" -o none
```

Apply has no role-assignment rights (no Owner or User Access Administrator). Contributor on
rg-swastarter-dev also permits changes to the state account; the owner accepts this. Blob lease
locking, versioning, soft delete and the account CanNotDelete lock mitigate that access. The root
stack never manages the state account, and its CanNotDelete lock makes a group delete fail.

**5. needs owner login — back up, migrate authoritative state and verify no changes**

Finish PR #18's manual apply with your own Azure/GitHub login before continuing.
Before step 5, set `STATE_DIR` in this terminal to the absolute directory containing the
authoritative existing local state and updated configuration.
Do not migrate a new checkout's empty state. Backups contain secrets: keep them private, never commit or upload them.
Run in the same Bash terminal as step 6. When prompted, enter the JSON list matching your real allowed_origins;
leave blank only if the existing state uses the module default. This becomes STARTER_INFRA_ALLOWED_ORIGINS.

```bash
source "$HOME/.starter-infra-ci.env"
: "${STATE_DIR:?set STATE_DIR to the authoritative Terraform state directory}"
cd "$STATE_DIR"
test -s terraform.tfstate
unset STARTER_ZERO_DIFF_VERIFIED
for variable in "${!TF_VAR_@}"; do unset "$variable"; done
export ARM_SUBSCRIPTION_ID="$SUB" ARM_TENANT_ID="$TENANT" ARM_USE_OIDC=false ARM_USE_AZUREAD=true ARM_RESOURCE_PROVIDER_REGISTRATIONS=none
unset ARM_CLIENT_ID GITHUB_TOKEN GH_TOKEN TF_CLI_ARGS TF_CLI_ARGS_plan
export TF_VAR_project_name=swastarter TF_VAR_environment=dev TF_VAR_location=eastus2 TF_VAR_github_owner=quaz579 TF_VAR_github_repository=blazor-swa-starter
printf 'allowed_origins JSON (blank for module default): '
IFS= read -r ALLOWED_ORIGINS
unset TF_VAR_allowed_origins
if [ -n "$ALLOWED_ORIGINS" ]; then
  ALLOWED_ORIGINS=$(printf '%s' "$ALLOWED_ORIGINS" | jq -ce 'if type == "array" and all(.[]; type == "string") then . else error("expected JSON list of strings") end')
  export TF_VAR_allowed_origins="$ALLOWED_ORIGINS"
fi
umask 077
backup=$(mktemp -d "$HOME/starter-state-backup.$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")
cp terraform.tfstate "$backup/terraform.tfstate"
if [ -f terraform.tfstate.backup ]; then cp terraform.tfstate.backup "$backup/"; fi
cat > backend_override.tf <<'BACKEND'
terraform {
  backend "azurerm" {
    use_azuread_auth = true
    use_oidc         = true
  }
}
BACKEND
tofu init -migrate-state -force-copy -backend-config="resource_group_name=$SRG" -backend-config="storage_account_name=$SA" -backend-config=container_name=tfstate -backend-config=key=blazor-swa-starter.tfstate -backend-config=use_oidc=false
(
  set -euo pipefail
  shopt -s nullglob
  tfvars=( *.tfvars *.tfvars.json )
  for f in "${tfvars[@]}"; do cp "$f" "$backup/"; done
  restore() { for f in "${tfvars[@]}"; do cp "$backup/$f" "$f"; done; }
  trap restore EXIT
  for f in "${tfvars[@]}"; do rm "$f"; done
  set +e
  tofu plan -input=false -no-color -detailed-exitcode -exclude=github_actions_secret.swa_deploy_token
  status=$?
  set -e
  if [ "$status" -ne 0 ]; then
    printf 'STOP: pre-enable plan must show No changes (exit 0); got %s. Reconcile CI variables with authoritative settings first.\n' "$status" >&2
    exit 1
  fi
)
export STARTER_ZERO_DIFF_VERIFIED=true
```

Expect "No changes" and exit 0 before continuing.
The migration temporarily overrides use_oidc=false for the owner's Azure CLI login; CI uses OIDC=true.
The zero-diff check temporarily removes all tfvars and restores them on exit, so it checks CI's actual inputs.
Run this plan privately: it can show sensitive diagnostics. Keep local backups even after migration.
If the SWA is replaced, CI never refreshes AZURE_STATIC_WEB_APPS_API_TOKEN. Use the following
manual recovery after reviewing the destructive changes; do not run it as part of bootstrap.

**5a. needs owner login — OPTIONAL destructive manual apply / SWA secret refresh**

```bash
source "$HOME/.starter-infra-ci.env"
: "${STATE_DIR:?set STATE_DIR to the authoritative Terraform state directory}"
cd "$STATE_DIR"
GITHUB_TOKEN=$(gh auth token --user quaz579) tofu apply
```

No -exclude is used for manual recovery: the GitHub provider refreshes the deploy-token secret.
The state account's CanNotDelete lock still makes a resource-group delete fail.
After recovery, repeat step 5's zero-diff check before enabling or resuming CI.

**6. needs owner login — repository variables, on-switch LAST**

Only continue after step 5 succeeds. No secrets are created. Every gh command selects quaz579 explicitly.

```bash
source "$HOME/.starter-infra-ci.env"
test "${STARTER_ZERO_DIFF_VERIFIED:-}" = true
for kv in \
  "AZURE_TENANT_ID=$TENANT" \
  "AZURE_SUBSCRIPTION_ID=$SUB" \
  "STARTER_INFRA_PLAN_CLIENT_ID=$PLAN_ID" \
  "STARTER_INFRA_APPLY_CLIENT_ID=$APPLY_ID" \
  "STARTER_INFRA_STATE_RG=$SRG" \
  "STARTER_INFRA_STATE_ACCOUNT=$SA" \
  'STARTER_INFRA_STATE_CONTAINER=tfstate' \
  'STARTER_INFRA_STATE_KEY=blazor-swa-starter.tfstate' \
  'STARTER_INFRA_PROJECT_NAME=swastarter' \
  'STARTER_INFRA_ENVIRONMENT=dev' \
  'STARTER_INFRA_LOCATION=eastus2'; do
  GH_TOKEN=$(gh auth token --user quaz579) gh variable set "${kv%%=*}" -R quaz579/blazor-swa-starter --body "${kv#*=}"
done
GH_TOKEN=$(gh auth token --user quaz579) gh variable set STARTER_INFRA_ALLOWED_ORIGINS -R quaz579/blazor-swa-starter --body "${ALLOWED_ORIGINS:-}"
GH_TOKEN=$(gh auth token --user quaz579) gh variable set STARTER_INFRA_CI -R quaz579/blazor-swa-starter --body true
```

**7. needs owner login — OPTIONAL branch protection requiring stable check name Infra plan**

The job name is stable: Infra plan. Path-filtered workflows do not report a check on unrelated PRs:
requiring it globally can leave them waiting. Fork/Dependabot PRs are skipped. A destructive PR fails
Infra plan and needs an owner bypass to merge if required. Prefer a path-aware ruleset/check policy.
The following adds the context to EXISTING branch protection without replacing its other rules.
If main has no protection yet, configure a path-aware ruleset in GitHub instead.

```bash
source "$HOME/.starter-infra-ci.env"
printf '{"contexts":["Infra plan"]}\n' | GH_TOKEN=$(gh auth token --user quaz579) gh api --method POST -H 'Accept: application/vnd.github+json' repos/quaz579/blazor-swa-starter/branches/main/protection/required_status_checks/contexts --input - >/dev/null
```

## Teardown

```sh
cd infrastructure/terraform
terraform destroy
```

The resource group also holds the external CI state account and managed identities, and the account's
CanNotDelete lock makes a full destroy fail. For deliberate decommissioning, first back up/migrate state
out and preserve or relocate those external resources. Routine CI never removes the lock.

After deliberate teardown, `terraform apply` re-provisions app resources (a random
6-character suffix keeps the storage account and Log Analytics workspace names unique across a
destroy/apply cycle), and re-runs `github.tf` to rewrite the deploy-token secret.

`apply`, `destroy`, and `gh repo create` mutate real resources, so they aren't something to
re-run casually against a repo that's already live — the read-only checks (`terraform init`,
`terraform validate`, `terraform fmt -check -recursive`, `terraform plan`) are what
`.claude/agents/swa-infra.md` runs by default, and what to reach for to confirm the
configuration is still sound without changing anything.

## .NET 10 on managed functions

Azure Static Web Apps managed functions support `dotnet-isolated:10.0`, selected by
`src/App.Web/wwwroot/staticwebapp.config.json`. The SDK source of truth is `global.json`:
keep its floor at `10.0.100` with `rollForward: latestFeature`, and never raise the floor above
`10.0.200` while that is Oryx's newest available SDK. CI and development can roll forward to
newer feature bands; Oryx cannot roll backward from a higher floor.

A green preview `deploy` and `smoke-preview`, including `/api/health`, gate managed Functions
compatibility in this repo's region. CI publishes the frontend itself with `dotnet publish`
and uploads it with `skip_app_build: true`, so the version marker is stamped before the PWA asset
hashes are computed; Oryx still builds the Functions API, so the SDK floor above applies to it.

## Optional private org-app runner profile

Set `RUNNER_PROFILE=org-app` for private `bengrossmandotus` apps. Only same-repo PRs
from OWNER, MEMBER or COLLABORATOR authors qualify; other PRs stay hosted and cannot
access the status secret. Org apps default to `RUNNER_FALLBACK_ENABLED=true`: a
checkout-free hosted preflight uses `RUNNER_STATUS_TOKEN` (org runner-read) to prefer
online, idle `nuc-org-1` with label `factory-apps`, falling back to hosted on busy,
offline or API failure. `RUNNER_MODE=hosted` forces hosted without a preflight;
missing/false fallback sends eligible jobs directly to the nuc without a preflight.
The Default org runner group permits all repositories; no enrollment hook is needed.
Org workflow defaults are read-only. Every job declares `permissions:` explicitly;
`cd tests && npm run check:workflows` checks this explicitly.
The e2e and e2e-poc-auth jobs run in parallel after build-test for every profile;
the single nuc listener queues jobs when both selectors choose it.

## Served build version

Every deploy generates `/version.json` before publishing the web app, then uploads the
prebuilt `artifacts/web/wwwroot`. Check the live build with:

```sh
curl -s https://<host>/version.json
```

Compare `sha` with the full `main` HEAD SHA in GitHub (or `git ls-remote origin refs/heads/main`).
A mismatch can reveal a skipped deployment. The JSON contains `sha`, `starter_tag`, `built_at`
(UTC ISO timestamp), `workflow_run_id`, and `run_attempt` (strings). Push deployments use
`GITHUB_SHA`; pull-request deployments use `github.event.pull_request.head.sha`, not the
synthetic merge-ref SHA, even though checkout/build still uses the PR merge ref.

`starter-version` is a committed, single-line starter release tag. Before tagging a starter
release, bump this file to that release's tag in the release commit. The Starter version CI
guard checks format on every PR; tag pushes matching `v*` fail unless the file equals the tag name.
The factory copies it
with the repository at generation time and must retain that value in generated products;
product releases must not replace it with their own version. If the factory adopts a newer
starter baseline, copy that baseline's `starter-version` too. Missing or empty files produce
`unknown`; the marker does not infer a starter release from product git tags.

`scripts/write-version-marker.mjs` is shared by CI and both local start scripts. Local runs
use git HEAD (or `local` without git), `workflow_run_id: "local"`, and `run_attempt: "0"`.
Without `VERSION_SHA`, `built_at` is the HEAD commit time from `git log -1 --format=%cI`,
or the fixed `1970-01-01T00:00:00.000Z` when git is unavailable. CI sets `VERSION_SHA` and
keeps the real build time. The script writes ignored `index.html` and `version.json` under
`src/App.Web/obj/version-marker/`, keeping generated output outside the factory receipt inputs.
MSBuild serves and publishes both files as `/index.html` and `/version.json`, replacing the
tracked HTML template. Stamping happens before publish so the service-worker asset hashes match
the HTML. Local start scripts preserve
the declared development asset cache headers so the marker retains `no-store` through the SWA
proxy. The template's
`app-version` meta defaults to `local` for a plain build without generation.

The marker is anonymous, excluded from SPA fallback, and served with `Cache-Control: no-store`.
Both service workers fetch it from the network without cache access. An already-cached PWA
index can still contain an older meta tag; compare fresh HTTP responses for `/` and
`/version.json`, as the smoke check does. The published worker checks for updates every 60 seconds,
skips the waiting phase, and claims open clients. It fetches navigations and static files from the
network first, with a four-second timeout and cached fallback; fingerprinted framework assets stay
cache-first. The worker script and asset manifest use no-cache response headers, and API and SWA
authentication requests are never served from cache. The cached app shell remains available offline.
An app already controlled by the older worker still serves its cached shell on the first load after
this change deploys. The new worker installs and takes over; the new build appears on the next normal
reload. Until the old worker's cached `service-worker-assets.js` expires (up to its 30-second
max-age), it may not detect the update. The old page may show its “New version available” prompt
once; no cache clear or hard refresh is needed.
