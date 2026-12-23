import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(root, path), 'utf8');

function createWorker({ assets = [], cacheNames = ['offline-cache-test'], fireTimeouts = false, fetchImpl } = {}) {
  const origin = 'https://app.test';
  const listeners = {};
  const cacheData = new Map(cacheNames.map(name => [name, new Map()]));
  const state = {
    cacheNames,
    cacheOpens: [],
    cacheDeletes: [],
    cacheMatches: [],
    addedAssets: [],
    fetchCalls: [],
    skipWaitingCalls: 0,
    claimCalls: 0,
    timeoutDelays: [],
  };
  let nextTimerId = 0;
  const keyFor = request => new URL(typeof request === 'string' ? request : request.url, `${origin}/`).href;
  const caches = {
    async open(name) {
      state.cacheOpens.push(name);
      if (!cacheData.has(name)) cacheData.set(name, new Map());
      return {
        async addAll(requests) { state.addedAssets.push(...requests); },
        async match(request) {
          const key = keyFor(request);
          state.cacheMatches.push(key);
          return cacheData.get(name).get(key) ?? null;
        },
      };
    },
    async keys() { return [...cacheData.keys()]; },
    async delete(name) {
      state.cacheDeletes.push(name);
      return cacheData.delete(name);
    },
  };
  class TestRequest {
    constructor(url, options) {
      this.url = keyFor(url);
      this.options = options;
    }
  }
  const context = vm.createContext({
    URL,
    AbortController,
    Request: TestRequest,
    console,
    setTimeout(callback, delay) {
      state.timeoutDelays.push(delay);
      const id = ++nextTimerId;
      if (fireTimeouts) callback();
      return id;
    },
    clearTimeout() {},
    self: {
      origin,
      assetsManifest: { version: 'test', assets },
      importScripts() {},
      addEventListener(name, handler) { listeners[name] = handler; },
      async skipWaiting() { state.skipWaitingCalls++; },
      clients: { async claim() { state.claimCalls++; } },
    },
    caches,
    async fetch(request, options) {
      state.fetchCalls.push({ request, options });
      if (options?.signal?.aborted) throw new Error('timeout');
      if (fetchImpl) return fetchImpl(request, options, state);
      const url = new URL(request.url ?? request, origin);
      return { ok: true, body: `network:${url.pathname}` };
    },
  });
  vm.runInContext(read('src/App.Web/wwwroot/service-worker.published.js'), context);
  return {
    listeners,
    state,
    seed(path, value) { cacheData.get('offline-cache-test').set(keyFor(path), value); },
    dispatch(request) {
      let response;
      listeners.fetch({ request: { method: 'GET', mode: 'cors', ...request }, respondWith(value) { response = value; } });
      return response;
    },
    async lifecycle(name) {
      let pending;
      listeners[name]({ waitUntil(value) { pending = value; } });
      await pending;
    },
  };
}

const request = (path, mode = 'cors') => ({ url: `https://app.test${path}`, method: 'GET', mode });

test('PublishedWorker_NavigationOnline_UsesNetworkResponse', async () => {
  const worker = createWorker();
  worker.seed('/index.html', { ok: true, body: 'cached index' });
  assert.deepEqual(await worker.dispatch(request('/account/orders', 'navigate')), { ok: true, body: 'network:/account/orders' });
  assert.equal(worker.state.fetchCalls.length, 1);
  assert.equal(worker.state.fetchCalls[0].options.cache, 'no-cache');
  assert.equal(worker.state.cacheMatches.length, 0);
  assert.deepEqual(await worker.dispatch(request('/index.html')), { ok: true, body: 'network:/index.html' });
});

test('PublishedWorker_NavigationOffline_FallsBackToCachedIndex', async () => {
  const worker = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  worker.seed('/index.html', { ok: true, body: 'cached index' });
  assert.deepEqual(await worker.dispatch(request('/account/orders', 'navigate')), { ok: true, body: 'cached index' });
  assert.equal(worker.state.cacheMatches[0], 'https://app.test/index.html');
});

test('PublishedWorker_NavigationTimeout_FallsBackToCachedIndex', async () => {
  const worker = createWorker({ fireTimeouts: true });
  worker.seed('/index.html', { ok: true, body: 'cached index' });
  assert.deepEqual(await worker.dispatch(request('/account/orders', 'navigate')), { ok: true, body: 'cached index' });
  assert.deepEqual(worker.state.timeoutDelays, [4000]);
});

test('PublishedWorker_FingerprintedFrameworkAsset_UsesCacheBeforeNetwork', async () => {
  const worker = createWorker();
  worker.seed('/_framework/X.abc123defg.wasm', { ok: true, body: 'cached wasm' });
  assert.deepEqual(await worker.dispatch(request('/_framework/X.abc123defg.wasm')), { ok: true, body: 'cached wasm' });
  assert.equal(worker.state.fetchCalls.length, 0);
});

for (const path of ['/css/app.css', '/_framework/blazor.webassembly.js', '/_framework/dotnet.js']) {
  test(`PublishedWorker_${path.replaceAll('/', '_')}_UsesNetworkThenCachedFallback`, async () => {
    const online = createWorker();
    online.seed(path, { ok: true, body: 'cached response' });
    assert.deepEqual(await online.dispatch(request(path)), { ok: true, body: `network:${path}` });
    assert.equal(online.state.fetchCalls.length, 1);
    assert.equal(online.state.fetchCalls[0].options.cache, 'no-cache');
    assert.equal(online.state.cacheMatches.length, 0);

    const offline = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
    offline.seed(path, { ok: true, body: 'cached response' });
    assert.deepEqual(await offline.dispatch(request(path)), { ok: true, body: 'cached response' });
    assert.equal(offline.state.cacheMatches[0], `https://app.test${path}`);
  });
}

test('PublishedWorker_ApiRequestOffline_NeverReadsCachedResponse', async () => {
  const worker = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  worker.seed('/api/x', { ok: true, body: 'cached api response' });
  await assert.rejects(worker.dispatch(request('/api/x')), /offline/);
  assert.equal(worker.state.cacheMatches.length, 0);
});

test('PublishedWorker_VersionRequest_UsesNetworkOnlyAndRejectsOffline', async () => {
  const online = createWorker();
  assert.deepEqual(await online.dispatch(request('/version.json')), { ok: true, body: 'network:/version.json' });
  assert.equal(online.state.fetchCalls[0].options.cache, 'no-store');
  assert.equal(online.state.cacheOpens.length, 0);

  const offline = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  offline.seed('/version.json', { ok: true, body: 'cached version' });
  await assert.rejects(offline.dispatch(request('/version.json')), /offline/);
  assert.equal(offline.state.cacheMatches.length, 0);
});

test('PublishedWorker_Install_PrecachesManifestAssetsThenSkipsWaiting', async () => {
  const assets = [
    { url: 'css/app.css', hash: 'sha256-css' },
    { url: '_framework/X.abc123defg.wasm', hash: 'sha256-wasm' },
    { url: 'version.json', hash: 'sha256-version' },
    { url: 'service-worker.js', hash: 'sha256-worker' },
    { url: 'staticwebapp.config.json', hash: 'sha256-config' },
  ];
  const worker = createWorker({ assets });
  await worker.lifecycle('install');
  assert.equal(worker.state.skipWaitingCalls, 1);
  assert.deepEqual(worker.state.addedAssets.map(asset => asset.url), [
    'https://app.test/css/app.css',
    'https://app.test/_framework/X.abc123defg.wasm',
  ]);
  assert.deepEqual(worker.state.addedAssets.map(asset => ({ integrity: asset.options.integrity, cache: asset.options.cache })), [
    { integrity: 'sha256-css', cache: 'no-cache' },
    { integrity: 'sha256-wasm', cache: 'no-cache' },
  ]);
});

test('PublishedWorker_Activate_DeletesOldOfflineCachesAndClaimsClients', async () => {
  const worker = createWorker({ cacheNames: ['offline-cache-old', 'offline-cache-test', 'unrelated-cache'] });
  await worker.lifecycle('activate');
  assert.deepEqual(worker.state.cacheDeletes, ['offline-cache-old']);
  assert.equal(worker.state.claimCalls, 1);
});

test('PublishedWorker_RegistrationAndRoutes_DisablePromptAndRevalidateWorkerScripts', () => {
  const index = read('src/App.Web/wwwroot/index.html');
  assert.match(index, /register\('service-worker\.js',\s*\{\s*scope:\s*'\.\/',\s*updateViaCache:\s*'none'\s*\}\)/);
  assert.match(index, /registration\.update\(\)/);
  assert.match(index, /},\s*60000\)/);
  assert.doesNotMatch(index, /confirm\s*\(|updatefound|controllerchange/);

  const config = JSON.parse(read('src/App.Web/wwwroot/staticwebapp.config.json'));
  for (const path of ['/service-worker.js', '/service-worker-assets.js']) {
    assert.equal(config.routes.find(route => route.route === path).headers['Cache-Control'], 'no-cache, no-store, must-revalidate');
  }
  assert.deepEqual(config.routes.find(route => route.route === '/api/__test/*').allowedRoles, ['seed-reset-disabled']);
  assert.equal(config.navigationFallback.rewrite, '/index.html');
  assert.deepEqual(config.navigationFallback.exclude, ['/version.json', '/images/*.{png,jpg,gif}', '/css/*', '/api/*']);
});
