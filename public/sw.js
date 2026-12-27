// scripts/build-sw.mjs supplies the hashed CSS and JS for this release.
// Only public shell files belong in this cache. Never store API responses,
// book content, account data or the URL of a shared book.
const { version, assets } = self.ovidBuild;
const CACHE = `ovid-shell-${version}`;
const SHELL = '/';

async function install() {
  // addAll is atomic. Keep the current worker if a new chunk failed to load.
  // Unknown assets can redirect to the SPA. Never cache HTML as a script.
  const files = [SHELL, ...assets].map(
    (url) =>
      new Request(url, {
        redirect: 'error',
        cache: url === SHELL ? 'reload' : 'default',
      })
  );
  const cache = await caches.open(CACHE);
  try {
    await cache.addAll(files);
  } catch (error) {
    // An empty cache must not displace the last working release on activation.
    if (!(await cache.match(SHELL))) await caches.delete(CACHE);
    throw error;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(install());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

async function activate() {
  const keys = await caches.keys();
  const old = keys.filter(
    (key) => key !== CACHE && key.startsWith('ovid-shell-')
  );
  // A reader in another window may still need the previous release's lazy
  // shelf chunks on Back. Keep one such release and always retire v1.
  const windows = await self.clients.matchAll({ includeUncontrolled: true });
  if (windows.length > 1) old.pop();
  if (keys.includes('ovid-v1')) old.push('ovid-v1');
  await Promise.all(old.map((key) => caches.delete(key)));
  await self.clients.claim();
}

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  // A normal Home Screen launch can start straight from disk. Keep explicit
  // links and payment returns on the network, including their status codes.
  const launch = req.mode === 'navigate' && url.pathname === SHELL;
  if (!url.search && (launch || assets.includes(url.pathname))) {
    event.respondWith(
      caches.match(req, { cacheName: CACHE }).then((hit) => hit || fetch(req))
    );
  } else if (
    !url.search &&
    /^\/static\/(js|css)\/[\w-]+\.[0-9a-f]+\.chunk\.(js|css)$/.test(
      url.pathname
    )
  ) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
  } else if (
    req.mode === 'navigate' &&
    /^\/(?:v2\/)?(?:book|shared)\//.test(url.pathname)
  ) {
    event.respondWith(
      fetch(req).catch(() => caches.match(SHELL, { cacheName: CACHE }))
    );
  }
});
