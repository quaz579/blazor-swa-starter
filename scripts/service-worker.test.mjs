import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(root, path), 'utf8');

function createWorker({ assets = [], cacheNames = ['offline-cache-test'], fetchImpl } = {}) {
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
  const timers = new Map();
  state.fireTimeouts = () => {
    for (const [id, callback] of timers) {
      timers.delete(id);
      callback();
    }
  };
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
    Response,
    console,
    setTimeout(callback, delay) {
      state.timeoutDelays.push(delay);
      const id = ++nextTimerId;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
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
      return new Response(`network:${url.pathname}`);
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
  worker.seed('/index.html', new Response('cached index'));
  assert.equal(await (await worker.dispatch(request('/account/orders', 'navigate'))).text(), 'network:/account/orders');
  assert.equal(worker.state.fetchCalls.length, 1);
  assert.equal(worker.state.fetchCalls[0].options.cache, 'no-cache');
  assert.equal(worker.state.cacheMatches.length, 0);
  assert.equal(await (await worker.dispatch(request('/index.html'))).text(), 'network:/index.html');
});

test('PublishedWorker_NavigationOffline_FallsBackToCachedIndex', async () => {
  const worker = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  worker.seed('/index.html', new Response('cached index'));
  assert.equal(await (await worker.dispatch(request('/account/orders', 'navigate'))).text(), 'cached index');
  assert.equal(worker.state.cacheMatches[0], 'https://app.test/index.html');
});

test('PublishedWorker_NavigationTimeout_FallsBackToCachedIndex', async () => {
  const worker = createWorker({
    fetchImpl: async (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    }),
  });
  worker.seed('/index.html', new Response('cached index'));
  const pending = worker.dispatch(request('/account/orders', 'navigate'));
  assert.equal(worker.state.fetchCalls.length, 1);
  assert.deepEqual(worker.state.timeoutDelays, [4000]);
  worker.state.fireTimeouts();
  assert.equal(await (await pending).text(), 'cached index');
});

test('PublishedWorker_NavigationOpaqueRedirect_ReturnsNetworkResponseUnchanged', async () => {
  const redirect = { type: 'opaqueredirect', status: 0, ok: false, body: null };
  const worker = createWorker({ fetchImpl: async () => redirect });
  worker.seed('/index.html', new Response('cached index'));
  assert.equal(await worker.dispatch(request('/account/orders', 'navigate')), redirect);
  assert.equal(worker.state.cacheMatches.length, 0);
});

test('PublishedWorker_NavigationNotFound_Returns404InsteadOfCachedIndex', async () => {
  const worker = createWorker({ fetchImpl: async () => new Response('not found', { status: 404 }) });
  worker.seed('/index.html', new Response('cached index'));
  const response = await worker.dispatch(request('/account/orders', 'navigate'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'not found');
});

test('PublishedWorker_NavigationServerError_UsesCacheWhenAvailableAndReturns503Otherwise', async () => {
  const cached = createWorker({ fetchImpl: async () => new Response('server error', { status: 503 }) });
  cached.seed('/index.html', new Response('cached index'));
  const cachedResponse = await cached.dispatch(request('/account/orders', 'navigate'));
  assert.equal(await cachedResponse.text(), 'cached index');

  const uncached = createWorker({ fetchImpl: async () => new Response('server error', { status: 503 }) });
  const serverError = await uncached.dispatch(request('/account/orders', 'navigate'));
  assert.equal(serverError.status, 503);
  assert.equal(await serverError.text(), 'server error');
});

test('PublishedWorker_StaticNotFound_Returns404InsteadOfCachedFile', async () => {
  const worker = createWorker({ fetchImpl: async () => new Response('not found', { status: 404 }) });
  worker.seed('/css/app.css', new Response('cached stylesheet'));
  const response = await worker.dispatch(request('/css/app.css'));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'not found');
});

for (const status of [204, 205, 304]) {
  test(`PublishedWorker_NullBodyStatus${status}_ReturnsNetworkResponseUnchanged`, async () => {
    const response = {
      status,
      body: new ReadableStream({ start(controller) { controller.close(); } }),
    };
    const worker = createWorker({ fetchImpl: async () => response });
    worker.seed('/css/app.css', new Response('cached stylesheet'));

    assert.equal(await worker.dispatch(request('/css/app.css')), response);
    assert.equal(worker.state.cacheMatches.length, 0);
  });
}

test('PublishedWorker_RedirectedStaticResponse_ReturnsOriginalResponseWithFinalUrl', async () => {
  const response = {
    type: 'basic',
    status: 200,
    statusText: 'OK',
    headers: new Headers({ 'Content-Type': 'text/css' }),
    body: {},
    redirected: true,
    url: 'https://app.test/target/style.css',
    clone() { return new Response('body { background: url(image.png); }'); },
  };
  const worker = createWorker({ fetchImpl: async () => response });

  const result = await worker.dispatch(request('/redirect.css'));
  assert.equal(result, response);
  assert.equal(result.url, 'https://app.test/target/style.css');
  assert.equal(result.redirected, true);
});

for (const [path, mode] of [['/account/orders', 'navigate'], ['/css/app.css', 'cors']]) {
  test(`PublishedWorker_${path.replaceAll('/', '_')}_StalledBodyFallsBackToCache`, async () => {
    let bodyReadStarted;
    const readingStarted = new Promise(resolve => { bodyReadStarted = resolve; });
    let cloneCalls = 0;
    const readBody = ({ signal }) => {
      bodyReadStarted();
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
      });
    };
    const worker = createWorker({
      fetchImpl: async (_, { signal }) => ({
        type: 'basic',
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'text/html' },
        body: {},
        arrayBuffer() { return readBody({ signal }); },
        clone() {
          cloneCalls++;
          return { arrayBuffer() { return readBody({ signal }); } };
        },
      }),
    });
    const key = mode === 'navigate' ? '/index.html' : path;
    worker.seed(key, new Response(`cached ${path}`));
    const pending = worker.dispatch(request(path, mode));
    assert.equal(worker.state.fetchCalls.length, 1);
    await readingStarted;
    worker.state.fireTimeouts();
    assert.equal(await (await pending).text(), `cached ${path}`);
    assert.equal(cloneCalls, 1);
  });
}

test('PublishedWorker_NetworkFirstResponse_StreamsCompleteBodyAndPreservesMetadata', async () => {
  const worker = createWorker({
    fetchImpl: async () => new Response('fresh stylesheet', {
      status: 200,
      statusText: 'Fine',
      headers: { 'Content-Type': 'text/css; charset=utf-8' },
    }),
  });
  const response = await worker.dispatch(request('/css/app.css'));
  assert.equal(response.status, 200);
  assert.equal(response.statusText, 'Fine');
  assert.equal(response.headers.get('Content-Type'), 'text/css; charset=utf-8');
  assert.equal(await response.text(), 'fresh stylesheet');
});

test('PublishedWorker_FingerprintedFrameworkAsset_UsesCacheBeforeNetwork', async () => {
  const worker = createWorker();
  worker.seed('/_framework/X.abc123defg.wasm', new Response('cached wasm'));
  assert.equal(await (await worker.dispatch(request('/_framework/X.abc123defg.wasm'))).text(), 'cached wasm');
  assert.equal(worker.state.fetchCalls.length, 0);
});

for (const path of ['/css/app.css', '/_framework/blazor.webassembly.js', '/_framework/dotnet.js']) {
  test(`PublishedWorker_${path.replaceAll('/', '_')}_UsesNetworkThenCachedFallback`, async () => {
    const online = createWorker();
    online.seed(path, new Response('cached response'));
    assert.equal(await (await online.dispatch(request(path))).text(), `network:${path}`);
    assert.equal(online.state.fetchCalls.length, 1);
    assert.equal(online.state.fetchCalls[0].options.cache, 'no-cache');
    assert.equal(online.state.cacheMatches.length, 0);

    const offline = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
    offline.seed(path, new Response('cached response'));
    assert.equal(await (await offline.dispatch(request(path))).text(), 'cached response');
    assert.equal(offline.state.cacheMatches[0], `https://app.test${path}`);
  });
}

test('PublishedWorker_ApiRequestOffline_NeverReadsCachedResponse', async () => {
  const worker = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  worker.seed('/api/x', new Response('cached api response'));
  await assert.rejects(worker.dispatch(request('/api/x')), /offline/);
  assert.equal(worker.state.cacheMatches.length, 0);
});

test('PublishedWorker_VersionRequest_UsesNetworkOnlyAndRejectsOffline', async () => {
  const online = createWorker();
  assert.equal(await (await online.dispatch(request('/version.json'))).text(), 'network:/version.json');
  assert.equal(online.state.fetchCalls[0].options.cache, 'no-store');
  assert.equal(online.state.cacheOpens.length, 0);

  const offline = createWorker({ fetchImpl: async () => { throw new Error('offline'); } });
  offline.seed('/version.json', new Response('cached version'));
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
