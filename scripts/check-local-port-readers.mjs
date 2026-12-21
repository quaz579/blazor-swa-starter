import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLocalPorts, root } from './local-ports.mjs';

const ports = readLocalPorts();

const errors = [];

function report(path, actual, expected) {
  if (String(actual) !== String(expected)) {
    errors.push(`${path}: ${actual} != ${expected}`);
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(resolve(root, path), 'utf8'));
}

const swaPath = 'swa-cli.config.json';
const swaApp = readJson(swaPath).configurations.app;
report(`${swaPath} appDevserverUrl`, new URL(swaApp.appDevserverUrl).port, ports.WEB_PORT);
report(`${swaPath} apiDevserverUrl`, new URL(swaApp.apiDevserverUrl).port, ports.API_PORT);
report(`${swaPath} port`, swaApp.port, ports.SWA_PORT);

for (const path of [
  'src/App.Web/wwwroot/appsettings.Development.json',
  'src/App.Web/wwwroot/appsettings.E2E.json',
]) {
  const settings = readJson(path);
  report(path, new URL(settings.ApiBaseUrl).port, ports.SWA_PORT);
}

const azuritePath = 'src/App.Tests/Storage/AzuriteFactAttribute.cs';
const azuriteSource = readFileSync(resolve(root, azuritePath), 'utf8');
const connectPort = azuriteSource.match(/client\.Connect\(System\.Net\.IPAddress\.Loopback,\s*(\d+)\)/);
if (connectPort) {
  report(azuritePath, connectPort[1], ports.AZURITE_BLOB_PORT);
} else {
  const localPortsSource = readFileSync(resolve(root, 'src/App.Tests/Storage/AzuriteLocalPorts.cs'), 'utf8');
  const usesPort = azuriteSource.match(/client\.Connect\(System\.Net\.IPAddress\.Loopback,\s*LocalPorts\.Get\("AZURITE_BLOB_PORT", 10000\)\)/);
  if (!azuriteSource.includes('LocalPorts.Get("AZURITE_BLOB_PORT", 10000)') ||
      !localPortsSource.includes('Environment.GetEnvironmentVariable(name)') ||
      !usesPort) {
    errors.push(`${azuritePath}: expected AZURITE_BLOB_PORT with a default fallback`);
  }
}

const hostPath = 'src/App.Api/host.json';
const origins = readJson(hostPath).host.cors.allowedOrigins;
if (origins.length !== 2) {
  errors.push(`${hostPath} CORS origins: expected 2, found ${origins.length}`);
}
for (const origin of origins) {
  report(`${hostPath} CORS origin`, new URL(origin).port, ports.WEB_PORT);
}

const devcontainerPath = '.devcontainer/devcontainer.json';
const devcontainer = readJson(devcontainerPath);
const expectedForwardPorts = [
  Number(ports.SWA_PORT),
  Number(ports.WEB_PORT),
  Number(ports.API_PORT),
  Number(ports.AZURITE_BLOB_PORT),
  Number(ports.AZURITE_QUEUE_PORT),
  Number(ports.AZURITE_TABLE_PORT),
];
if (JSON.stringify(devcontainer.forwardPorts) !== JSON.stringify(expectedForwardPorts)) {
  errors.push(`${devcontainerPath} forwardPorts: ${devcontainer.forwardPorts.join(', ')} != ${expectedForwardPorts.join(', ')}`);
}

const expectedLabels = new Map([
  [String(ports.SWA_PORT), 'SWA CLI'],
  [String(ports.WEB_PORT), 'Blazor Web App'],
  [String(ports.API_PORT), 'Azure Functions'],
  [String(ports.AZURITE_BLOB_PORT), 'Azurite Blob'],
  [String(ports.AZURITE_QUEUE_PORT), 'Azurite Queue'],
  [String(ports.AZURITE_TABLE_PORT), 'Azurite Table'],
]);
const actualAttributePorts = Object.keys(devcontainer.portsAttributes);
const expectedAttributePorts = [...expectedLabels.keys()].sort((left, right) => Number(left) - Number(right));
actualAttributePorts.sort((left, right) => Number(left) - Number(right));
if (JSON.stringify(actualAttributePorts) !== JSON.stringify(expectedAttributePorts)) {
  errors.push(`${devcontainerPath} portsAttributes: ${actualAttributePorts.join(', ')} != ${expectedAttributePorts.join(', ')}`);
}
for (const [port, settings] of Object.entries(devcontainer.portsAttributes)) {
  report(`${devcontainerPath} portsAttributes label for ${port}`, settings.label, expectedLabels.get(port));
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`FAIL: ${error}`);
  }
  process.exit(1);
}

