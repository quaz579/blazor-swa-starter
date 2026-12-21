import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = mkdtempSync(join(tmpdir(), 'local-port-reader-regression-'));
const scratchRoot = join(tempRoot, 'repo');
const keys = [
  'SWA_PORT',
  'WEB_PORT',
  'API_PORT',
  'AZURITE_BLOB_PORT',
  'AZURITE_QUEUE_PORT',
  'AZURITE_TABLE_PORT',
];
const assignedPorts = {
  SWA_PORT: '20020',
  WEB_PORT: '20021',
  API_PORT: '20022',
  AZURITE_BLOB_PORT: '20023',
  AZURITE_QUEUE_PORT: '20024',
  AZURITE_TABLE_PORT: '20025',
};
const shippedDefaults = {
  SWA_PORT: '4280',
  WEB_PORT: '5158',
  API_PORT: '7071',
  AZURITE_BLOB_PORT: '10000',
  AZURITE_QUEUE_PORT: '10001',
  AZURITE_TABLE_PORT: '10002',
};
const files = [
  '.gitignore',
  'swa-cli.config.json',
  'scripts/check-local-port-readers.mjs',
  'scripts/local-ports.mjs',
  'scripts/ports.env',
  'scripts/start-e2e.sh',
  'scripts/start-local.sh',
  'scripts/write-local-port-config.mjs',
  'src/App.Api/host.json',
  'src/App.Tests/Storage/AzuriteFactAttribute.cs',
  'src/App.Tests/Storage/AzuriteLocalPorts.cs',
  'src/App.Web/Program.cs',
  'src/App.Web/wwwroot/appsettings.Development.json',
  'src/App.Web/wwwroot/appsettings.E2E.json',
  'tests/helpers/seed-azurite-fixtures.ts',
  'tests/helpers/ports.ts',
  'tests/playwright.config.ts',
];

function prepareScratch() {
  rmSync(scratchRoot, { recursive: true, force: true });
  for (const relativePath of files) {
    const source = resolve(repoRoot, relativePath);
    const destination = resolve(scratchRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination);
  }
}

function cleanPortEnvironment(overrides = {}) {
  const env = { ...process.env };
  for (const key of keys) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

function runNode(script, env = {}) {
  return spawnSync(process.execPath, [script], {
    cwd: scratchRoot,
    env: cleanPortEnvironment(env),
    encoding: 'utf8',
  });
}

function runChecker(label, shouldPass, env = {}) {
  const result = runNode('scripts/check-local-port-readers.mjs', env);
  if (shouldPass) {
    assert.equal(result.status, 0, `${label} should pass\n${result.stdout}${result.stderr}`);
    console.log(`PASS: ${label}`);
  } else {
    assert.notEqual(result.status, 0, `${label} should fail`);
    assert.match(result.stderr, /FAIL:/, `${label} should report a checker failure`);
    console.log(`PASS: ${label} (checker rejected the drift)`);
  }
}

function runWriterAndCheck(label, expectedPorts, env = {}) {
  const result = runNode('scripts/write-local-port-config.mjs', env);
  assert.equal(result.status, 0, `${label} config generation should pass\n${result.stderr}`);
  const generatedPath = resolve(scratchRoot, '.azurite/run/local-ports.env');
  assert.ok(existsSync(generatedPath), `${label} should generate the ignored config`);
  const expectedContent = `${keys.map((key) => `${key}=${expectedPorts[key]}`).join('\n')}\n`;
  assert.equal(readFileSync(generatedPath, 'utf8'), expectedContent);
  console.log(`PASS: ${label} generated ignored config uses effective ports`);
}

function assignPortsEnv(ports) {
  const path = resolve(scratchRoot, 'scripts/ports.env');
  const source = readFileSync(path, 'utf8');
  const replaced = new Set();
  const updated = source.replace(/^([A-Z_]+)=\d+$/gm, (line, key) => {
    if (!(key in ports)) return line;
    replaced.add(key);
    return `${key}=${ports[key]}`;
  });
  assert.deepEqual([...replaced].sort(), [...keys].sort(), 'ports.env must contain all six assignments');
  writeFileSync(path, updated);
}

try {
  prepareScratch();
  assignPortsEnv(shippedDefaults);
  runChecker('default ports.env', true);
  runWriterAndCheck('default ports.env', shippedDefaults);

  prepareScratch();
  assignPortsEnv(assignedPorts);
  runChecker('six values assigned in ports.env to 20020-20025', true);
  runWriterAndCheck('file-assigned 20020-20025 block', assignedPorts);

  prepareScratch();
  assignPortsEnv(shippedDefaults);
  runChecker('20020-20025 environment override over default ports.env', true, assignedPorts);
  runWriterAndCheck('environment-assigned 20020-20025 block', assignedPorts, assignedPorts);

  prepareScratch();
  const startLocalPath = resolve(scratchRoot, 'scripts/start-local.sh');
  const startLocal = readFileSync(startLocalPath, 'utf8');
  assert.ok(startLocal.includes('--port "$SWA_PORT"'), 'start-local.sh must contain the expected SWA port argument');
  writeFileSync(startLocalPath, startLocal.replace('--port "$SWA_PORT"', '--port 4280'));
  runChecker('hard-coded SWA port in start-local.sh', false);

  prepareScratch();
  const swaConfigPath = resolve(scratchRoot, 'swa-cli.config.json');
  const swaConfig = JSON.parse(readFileSync(swaConfigPath, 'utf8'));
  swaConfig.configurations.app.outputLocation = 'missing-output';
  writeFileSync(swaConfigPath, `${JSON.stringify(swaConfig, null, 2)}\n`);
  runChecker('changed SWA outputLocation', false);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
