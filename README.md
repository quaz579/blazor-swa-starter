# blazor-swa-starter

Blazor WebAssembly PWA + an Azure Functions isolated-worker managed API, deployed to Azure
Static Web Apps (Free tier), with a separate timer-only Function App for demo item cleanup.
Terraform provisions the Azure resources. .NET version comes from
[`global.json`](global.json).

The demo's Items sample keeps `POST` and `DELETE` `/api/items` anonymous. The optional POC auth
scaffold remains off unless explicitly enabled; the cleanup settings affect deletion only.

## Run it locally

Prerequisites: the .NET SDK `global.json` pins, Node 22.x, [Azure Functions Core Tools](https://learn.microsoft.com/azure/azure-functions/functions-run-local) v4,
the [SWA CLI](https://azure.github.io/static-web-apps-cli/) (`npm i -g @azure/static-web-apps-cli@2.1.0`), and Azurite >= 3.37.0.

```sh
./scripts/start-local.sh          # Azurite + Functions host + Blazor dev server + SWA CLI proxy
# open http://localhost:4280
./scripts/stop-local.sh           # tears down only what start-local.sh started
```

See [`LOCAL-DEV.md`](LOCAL-DEV.md) for what each script does and the exact ports.

## Deploy it

```sh
gh repo create <owner>/<repo> --public --source=.
cd infrastructure/terraform
export ARM_SUBSCRIPTION_ID=$(az account show --query id -o tsv)
export GITHUB_TOKEN=$(gh auth token)
terraform init && terraform apply
git push -u origin main
```

Terraform provisions the Static Web App, storage account, Application Insights, and cleanup
Function App, and writes the Static Web Apps deployment token to the GitHub repo as an Actions
secret. CI builds and deploys on every push to `main`; a separate OIDC workflow deploys the
timer function. Full sequence, the ordering wrinkle if you push before `apply`, and teardown:
[`DEPLOY.md`](DEPLOY.md).

## Tests

```sh
dotnet test BlazorSwaStarter.sln -c Release
```

Unit, component, integration, and E2E tiers, and how to run each: [`TESTING.md`](TESTING.md).

## Reusable building blocks

Use the starter's [field encryption](src/App.Api/Security/README.md) for protected string
fields and its [versioned JSON blob store](src/App.Api/Storage/README.md) for ETag-based
optimistic concurrency. Local Azurite development needs no encryption setup.

## More

- [`AGENTS.md`](AGENTS.md) — the agent contract: dependency graph, which `.claude/agents/`
  role owns what, the verified command table, and the doc-set rule.
- [`LOCAL-DEV.md`](LOCAL-DEV.md) — running the full stack locally.
- [`DEPLOY.md`](DEPLOY.md) — provisioning, CI/CD, and teardown.
- [`TESTING.md`](TESTING.md) — the test pyramid.
