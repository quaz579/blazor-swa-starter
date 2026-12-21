import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLocalPorts, root, writeJson } from './local-ports.mjs';

const ports = readLocalPorts();

function readJson(relativePath) {
  return JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
}

const swaPath = 'swa-cli.config.json';
const swaConfig = readJson(swaPath);
const app = swaConfig.configurations.app;
app.appDevserverUrl = `http://localhost:${ports.WEB_PORT}`;
app.apiDevserverUrl = `http://localhost:${ports.API_PORT}`;
app.port = Number(ports.SWA_PORT);
writeJson(swaPath, swaConfig);

for (const path of [
  'src/App.Web/wwwroot/appsettings.Development.json',
  'src/App.Web/wwwroot/appsettings.E2E.json',
]) {
  const settings = readJson(path);
  settings.ApiBaseUrl = `http://localhost:${ports.SWA_PORT}/`;
  writeJson(path, settings);
}

const hostPath = 'src/App.Api/host.json';
const hostConfig = readJson(hostPath);
hostConfig.host.cors.allowedOrigins = [
  `http://localhost:${ports.WEB_PORT}`,
  `https://localhost:${ports.WEB_PORT}`,
];
writeJson(hostPath, hostConfig, 4);

const devcontainerPath = '.devcontainer/devcontainer.json';
const devcontainer = readJson(devcontainerPath);
devcontainer.forwardPorts = [
  Number(ports.SWA_PORT),
  Number(ports.WEB_PORT),
  Number(ports.API_PORT),
  Number(ports.AZURITE_BLOB_PORT),
  Number(ports.AZURITE_QUEUE_PORT),
  Number(ports.AZURITE_TABLE_PORT),
];
devcontainer.portsAttributes = Object.fromEntries([
  [ports.SWA_PORT, { label: 'SWA CLI', onAutoForward: 'notify' }],
  [ports.WEB_PORT, { label: 'Blazor Web App', onAutoForward: 'notify' }],
  [ports.API_PORT, { label: 'Azure Functions', onAutoForward: 'notify' }],
  [ports.AZURITE_BLOB_PORT, { label: 'Azurite Blob', onAutoForward: 'silent' }],
  [ports.AZURITE_QUEUE_PORT, { label: 'Azurite Queue', onAutoForward: 'silent' }],
  [ports.AZURITE_TABLE_PORT, { label: 'Azurite Table', onAutoForward: 'silent' }],
]);
writeJson(devcontainerPath, devcontainer);
