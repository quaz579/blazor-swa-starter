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

function report(path, actual, expected) {
  if (String(actual) !== String(expected)) {
    errors.push(`${path}: ${actual} != ${expected}`);
  }
}

function requireText(path, expectedText) {
  if (!readText(path).includes(expectedText)) {
    errors.push(`${path}: missing ${expectedText}`);
  }
}

const portDefaults = Object.fromEntries(
  readText('scripts/ports.env')
    .split('\n')
    .map((line) => line.trim().match(/^([A-Z_]+)=(\d+)$/))
    .filter(Boolean)
    .map((match) => [match[1], match[2]]),
);

const swaPath = 'swa-cli.config.json';
const swaApp = readJson(swaPath).configurations.app;
report(`${swaPath} default appDevserverUrl`, new URL(swaApp.appDevserverUrl).port, portDefaults.WEB_PORT);
report(`${swaPath} default apiDevserverUrl`, new URL(swaApp.apiDevserverUrl).port, portDefaults.API_PORT);
report(`${swaPath} default port`, swaApp.port, portDefaults.SWA_PORT);

const hostPath = 'src/App.Api/host.json';
for (const origin of readJson(hostPath).host.cors.allowedOrigins) {
  report(`${hostPath} default CORS origin`, new URL(origin).port, portDefaults.WEB_PORT);
}

for (const path of [
  'src/App.Web/wwwroot/appsettings.Development.json',
  'src/App.Web/wwwroot/appsettings.E2E.json',
]) {
  if ('ApiBaseUrl' in readJson(path)) {
    errors.push(`${path}: ApiBaseUrl must be omitted so the client uses the SWA same-origin base`);
  }
}
requireText('src/App.Web/Program.cs', 'builder.Configuration["ApiBaseUrl"] ?? builder.HostEnvironment.BaseAddress');

const azuritePath = 'src/App.Tests/Storage/AzuriteFactAttribute.cs';
const azuriteSource = readText(azuritePath);
if (!azuriteSource.includes('LocalPorts.Get("AZURITE_BLOB_PORT", 10000)')) {
  errors.push(`${azuritePath}: expected AZURITE_BLOB_PORT with a default fallback`);
}
const localPortsPath = 'src/App.Tests/Storage/AzuriteLocalPorts.cs';
const localPortsSource = readText(localPortsPath);
for (const [key, fallback] of [
  ['AZURITE_BLOB_PORT', portDefaults.AZURITE_BLOB_PORT],
  ['AZURITE_QUEUE_PORT', portDefaults.AZURITE_QUEUE_PORT],
  ['AZURITE_TABLE_PORT', portDefaults.AZURITE_TABLE_PORT],
]) {
  if (!localPortsSource.includes(`Get("${key}", ${fallback})`)) {
    errors.push(`${localPortsPath}: expected ${key} default ${fallback}`);
  }
}
if (!localPortsSource.includes('Environment.GetEnvironmentVariable(name)')) {
  errors.push(`${localPortsPath}: expected port environment overrides`);
}

for (const path of ['scripts/start-local.sh', 'scripts/start-e2e.sh']) {
  const script = readText(path);
  requireText(path, 'write-local-port-config.mjs');
  requireText(path, '.azurite/run/local-ports.env');
  for (const [argument, key] of [
    ['--blobPort "$AZURITE_BLOB_PORT"', 'AZURITE_BLOB_PORT'],
    ['--queuePort "$AZURITE_QUEUE_PORT"', 'AZURITE_QUEUE_PORT'],
    ['--tablePort "$AZURITE_TABLE_PORT"', 'AZURITE_TABLE_PORT'],
    ['--port "$API_PORT"', 'API_PORT'],
    ['--urls "http://localhost:$WEB_PORT"', 'WEB_PORT'],
    ['--app-devserver-url "http://localhost:$WEB_PORT"', 'WEB_PORT'],
    ['--api-devserver-url "http://localhost:$API_PORT"', 'API_PORT'],
  ]) {
    if (!script.includes(argument)) {
      errors.push(`${path}: ${argument} must use ${key}=${ports[key]}`);
    }
  }
  if (!script.includes('--port "$SWA_PORT"')) {
    errors.push(`${path}: SWA --port must use SWA_PORT=${ports.SWA_PORT}`);
  }
  if (!script.includes('func start --port "$API_PORT" --cors "http://localhost:$WEB_PORT,https://localhost:$WEB_PORT"')) {
    errors.push(`${path}: Functions port and CORS must use API_PORT=${ports.API_PORT} and WEB_PORT=${ports.WEB_PORT}`);
  }
}

requireText('scripts/write-local-port-config.mjs', "resolve(root, '.azurite/run')");
requireText('scripts/write-local-port-config.mjs', 'const ports = readLocalPorts();');
requireText('.gitignore', '/.azurite/run/local-ports.env');

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`FAIL: ${error}`);
  }
  process.exit(1);
}
