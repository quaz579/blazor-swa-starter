import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLocalPorts, root } from './local-ports.mjs';

const ports = readLocalPorts();
const errors = [];

function readText(path) {
  return readFileSync(resolve(root, path), 'utf8');
}

function readJson(path) {
  return JSON.parse(readText(path));
}

function requireText(path, expectedText) {
  if (!readText(path).includes(expectedText)) {
    errors.push(`${path}: missing ${expectedText}`);
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function requireArgument(path, script, flag, value, portName) {
  const expected = new RegExp(`${escapeRegExp(flag)}\\s+"${escapeRegExp(value)}"`);
  if (!expected.test(script)) {
    errors.push(`${path}: ${flag} must use ${value} (${portName}=${ports[portName]})`);
  }

  const literal = new RegExp(`${escapeRegExp(flag)}\\s+["']?\\d{1,5}(?:["']|\\s|$)`);
  if (literal.test(script)) {
    errors.push(`${path}: ${flag} must not hard-code a port`);
  }
}

const portKeys = [
  'SWA_PORT',
  'WEB_PORT',
  'API_PORT',
  'AZURITE_BLOB_PORT',
  'AZURITE_QUEUE_PORT',
  'AZURITE_TABLE_PORT',
];

requireText('scripts/local-ports.mjs', "resolve(fileURLToPath(new URL('..', import.meta.url)))");
requireText('scripts/local-ports.mjs', "resolve(root, 'scripts/ports.env')");
requireText('scripts/local-ports.mjs', 'process.env[match[1]] || match[2]');
for (const key of portKeys) {
  requireText('scripts/local-ports.mjs', `'${key}'`);
}

const swaPath = 'swa-cli.config.json';
const swaApp = readJson(swaPath).configurations.app;
if (swaApp.outputLocation !== 'src/App.Web/bin/Debug/net10.0/wwwroot') {
  errors.push(`${swaPath} outputLocation: expected src/App.Web/bin/Debug/net10.0/wwwroot`);
}

// The tracked SWA and Functions defaults are fallbacks. The start scripts pass
// runtime values explicitly, so their literals must not be compared to ports.env.
readJson('src/App.Api/host.json');

for (const path of [
  'src/App.Web/wwwroot/appsettings.Development.json',
  'src/App.Web/wwwroot/appsettings.E2E.json',
]) {
  if ('ApiBaseUrl' in readJson(path)) {
    errors.push(`${path}: ApiBaseUrl must be omitted so the client uses the SWA same-origin base`);
  }
}
requireText('src/App.Web/Program.cs', 'builder.Configuration["ApiBaseUrl"] ?? builder.HostEnvironment.BaseAddress');

const helperPath = 'tests/helpers/ports.ts';
const helperSource = readText(helperPath);
requireText(helperPath, "'scripts', 'ports.env'");
requireText(helperPath, 'process.env[key]');
requireText(helperPath, "readFileSync(filePath, 'utf-8')");
const environmentStart = helperSource.indexOf('const environmentValue = process.env[key];');
const environmentEnd = helperSource.indexOf('const missing =', environmentStart);
const fileReadStart = helperSource.indexOf('for (const line of raw.split');
if (fileReadStart < 0 || environmentStart <= fileReadStart || environmentEnd < 0 ||
    !helperSource.slice(environmentStart, environmentEnd).includes('values[key] = parsed;')) {
  errors.push(`${helperPath}: environment overrides must replace file values`);
}
for (const key of portKeys) {
  requireText(helperPath, `'${key}'`);
}
requireText('tests/playwright.config.ts', "import { ports } from './helpers/ports';");
requireText('tests/playwright.config.ts', 'http://localhost:${ports.SWA_PORT}');
requireText('tests/helpers/seed-azurite-fixtures.ts', "import { ports } from './ports';");
requireText('tests/helpers/seed-azurite-fixtures.ts', 'http://localhost:${ports.SWA_PORT}');

const azuritePath = 'src/App.Tests/Storage/AzuriteFactAttribute.cs';
requireText(azuritePath, 'LocalPorts.Get("AZURITE_BLOB_PORT",');
const localPortsPath = 'src/App.Tests/Storage/AzuriteLocalPorts.cs';
const localPortsSource = readText(localPortsPath);
const environmentRead = localPortsSource.indexOf('Environment.GetEnvironmentVariable(name)');
const environmentReturn = localPortsSource.indexOf('return environmentPort;');
const fileFallback = localPortsSource.indexOf('return FileValues.GetValueOrDefault(name, fallback);');
if (environmentRead < 0 || environmentReturn <= environmentRead || fileFallback <= environmentReturn) {
  errors.push(`${localPortsPath}: environment override must take precedence over ports.env values`);
}
requireText(localPortsPath, 'if (int.TryParse(environmentValue, out var environmentPort)');
requireText(localPortsPath, 'File.ReadLines(path)');
for (const key of ['AZURITE_BLOB_PORT', 'AZURITE_QUEUE_PORT', 'AZURITE_TABLE_PORT']) {
  requireText(localPortsPath, `Get("${key}",`);
}

const writerPath = 'scripts/write-local-port-config.mjs';
requireText(writerPath, "import { readLocalPorts, root } from './local-ports.mjs';");
requireText(writerPath, 'const ports = readLocalPorts();');
requireText(writerPath, "resolve(root, '.azurite/run')");
requireText(writerPath, "resolve(outputDirectory, 'local-ports.env')");
requireText(writerPath, 'Object.entries(ports)');
requireText('.gitignore', '/.azurite/run/local-ports.env');

for (const path of ['scripts/start-local.sh', 'scripts/start-e2e.sh']) {
  const script = readText(path);
  const writerCall = 'node "$SCRIPT_DIR/write-local-port-config.mjs"';
  const generatedConfig = 'source "$REPO_ROOT/.azurite/run/local-ports.env"';
  const writerIndex = script.indexOf(writerCall);
  const sourceIndex = script.indexOf(generatedConfig);
  if (writerIndex < 0 || sourceIndex < 0 || writerIndex >= sourceIndex) {
    errors.push(`${path}: must generate then source .azurite/run/local-ports.env before starting services`);
  }

  requireArgument(path, script, '--blobPort', '$AZURITE_BLOB_PORT', 'AZURITE_BLOB_PORT');
  requireArgument(path, script, '--queuePort', '$AZURITE_QUEUE_PORT', 'AZURITE_QUEUE_PORT');
  requireArgument(path, script, '--tablePort', '$AZURITE_TABLE_PORT', 'AZURITE_TABLE_PORT');
  requireArgument(path, script, '--port', '$API_PORT', 'API_PORT');
  requireArgument(path, script, '--urls', 'http://localhost:$WEB_PORT', 'WEB_PORT');
  requireArgument(path, script, '--app-devserver-url', 'http://localhost:$WEB_PORT', 'WEB_PORT');
  requireArgument(path, script, '--api-devserver-url', 'http://localhost:$API_PORT', 'API_PORT');
  requireArgument(path, script, '--port', '$SWA_PORT', 'SWA_PORT');

  if (!script.includes('--cors "http://localhost:$WEB_PORT,https://localhost:$WEB_PORT"')) {
    errors.push(`${path}: Functions CORS must use WEB_PORT=${ports.WEB_PORT}`);
  }
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`FAIL: ${error}`);
  }
  process.exit(1);
}
