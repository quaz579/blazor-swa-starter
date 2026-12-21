import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

export function readLocalPorts() {
  const values = {};
  const path = resolve(root, 'scripts/ports.env');

  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = line.trim().match(/^([A-Z_]+)=(\d+)$/);
    if (match) {
      values[match[1]] = process.env[match[1]] || match[2];
    }
  }

  const keys = [
    'SWA_PORT',
    'WEB_PORT',
    'API_PORT',
    'AZURITE_BLOB_PORT',
    'AZURITE_QUEUE_PORT',
    'AZURITE_TABLE_PORT',
  ];
  const missing = keys.filter((key) => !values[key]);
  if (missing.length > 0) {
    throw new Error(`ports.env is missing values for: ${missing.join(', ')}`);
  }

  for (const key of keys) {
    const port = Number(values[key]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`${key} must be a valid port number`);
    }
  }

  return values;
}

export function writeJson(relativePath, value, indentation = 2) {
  const path = resolve(root, relativePath);
  const current = readFileSync(path, 'utf8');
  if (JSON.stringify(JSON.parse(current)) === JSON.stringify(value)) {
    return;
  }

  let content = `${JSON.stringify(value, null, indentation)}\n`;
  if (relativePath === '.devcontainer/devcontainer.json') {
    content = content.replace(/\n  "(features|postCreateCommand|customizations|forwardPorts|portsAttributes|remoteEnv)"/g, '\n\n  "$1"');
  }
  writeFileSync(path, content);
}
