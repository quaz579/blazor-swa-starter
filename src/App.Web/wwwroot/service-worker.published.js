// Caution! Be sure you understand the caveats before publishing an application with
// offline support. See https://aka.ms/blazor-offline-considerations

self.importScripts('./service-worker-assets.js');
self.addEventListener('install', event => event.waitUntil(onInstall()));
self.addEventListener('activate', event => event.waitUntil(onActivate()));
self.addEventListener('fetch', event => event.respondWith(onFetch(event)));

const cacheNamePrefix = 'offline-cache-';
const cacheName = `${cacheNamePrefix}${self.assetsManifest.version}`;
const offlineAssetsInclude = [/\.dll$/, /\.pdb$/, /\.wasm/, /\.html/, /\.js$/, /\.json$/, /\.css$/, /\.woff$/, /\.png$/, /\.jpe?g$/, /\.gif$/, /\.ico$/, /\.blat$/, /\.dat$/];
const offlineAssetsExclude = [
    /^version\.json$/,
    /^service-worker\.js$/,
    // Azure Static Web Apps consumes this deployment file and serves the SPA
    // fallback at its URL, so its published hash can never match in production.
    /^staticwebapp\.config\.json$/
];

// Replace with your base path if you are hosting on a subfolder. Ensure there is a trailing '/'.
const base = "/";
const baseUrl = new URL(base, self.origin);
const manifestUrlList = self.assetsManifest.assets.map(asset => new URL(asset.url, baseUrl).href);
const networkFirstPaths = ['/index.html', '/_framework/blazor.webassembly.js', '/_framework/dotnet.js', '/service-worker-assets.js'];
const networkTimeoutMs = 4000;

async function onInstall() {
    console.info('Service worker: Install');

    const assetsRequests = self.assetsManifest.assets
        .filter(asset => offlineAssetsInclude.some(pattern => pattern.test(asset.url)))
        .filter(asset => !offlineAssetsExclude.some(pattern => pattern.test(asset.url)))
        .map(asset => new Request(asset.url, { integrity: asset.hash, cache: 'no-cache' }));
    await caches.open(cacheName).then(cache => cache.addAll(assetsRequests));
    await self.skipWaiting();
}

async function onActivate() {
    console.info('Service worker: Activate');

    const cacheKeys = await caches.keys();
    await Promise.all(cacheKeys
        .filter(key => key.startsWith(cacheNamePrefix) && key !== cacheName)
        .map(key => caches.delete(key)));
    await self.clients.claim();
}

async function fetchWithTimeout(request) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), networkTimeoutMs);
    try {
        const response = await fetch(request, { signal: controller.signal, cache: 'no-cache' });
        if (response.type === 'opaqueredirect' || !response.body) {
            return response;
        }
        const body = await response.arrayBuffer();
        return new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers
        });
    } finally {
        clearTimeout(timer);
    }
}

async function networkFirst(request, cacheKey) {
    let response;
    try {
        response = await fetchWithTimeout(request);
    } catch (error) {
        const cache = await caches.open(cacheName);
        const cachedResponse = await cache.match(cacheKey);
        if (cachedResponse) {
            return cachedResponse;
        }
        throw error;
    }
    if (response.status >= 500 && response.status < 600) {
        const cache = await caches.open(cacheName);
        const cachedResponse = await cache.match(cacheKey);
        if (cachedResponse) {
            return cachedResponse;
        }
    }
    return response;
}

async function onFetch(event) {
    if (event.request.method !== 'GET') {
        return fetch(event.request);
    }

    const url = new URL(event.request.url);
    if (url.origin !== self.origin) {
        return fetch(event.request);
    }
    if (url.pathname === '/version.json') {
        return fetch(event.request, { cache: 'no-store' });
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')
        || url.pathname === '/.auth' || url.pathname.startsWith('/.auth/')) {
        return fetch(event.request);
    }

    const isOfflineResource = manifestUrlList.includes(event.request.url);
    if (url.pathname === '/index.html' || (event.request.mode === 'navigate' && !isOfflineResource)) {
        return networkFirst(event.request, 'index.html');
    }
    if (url.pathname.startsWith('/_framework/') && !networkFirstPaths.includes(url.pathname)) {
        const cache = await caches.open(cacheName);
        const cachedResponse = await cache.match(event.request);
        return cachedResponse || fetch(event.request);
    }

    return networkFirst(event.request, event.request);
}
