/*
 * Offline support.
 *
 * App files are cached under a versioned name and served from that cache, so a
 * page never mixes old and new files. A new version waits until the person
 * accepts it (or closes every tab).
 *
 * Question files live in their own cache and are refreshed in the background,
 * so newly added questions arrive without a version change. A request marked
 * "no-store" (the admin page) goes to the network first.
 *
 * VERSION is written by tools/version.mjs. Do not edit it by hand.
 */

const VERSION = '7b0b0cb9a4';
const SHELL_CACHE = `hazoura-app-${VERSION}`;
const QUESTION_CACHE = 'hazoura-questions';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './styles/main.css',
  './scripts/app.js',
  './scripts/questions.js',
  './scripts/storage.js',
  './scripts/text.js',
  './admin/',
  './admin/index.html',
  './admin/admin.css',
  './admin/admin.js',
  './admin/collection.js',
  './admin/import.js',
  './admin/xlsx.js',
  './admin/zip.js',
  './assets/fonts/plex-arabic-regular.woff2',
  './assets/fonts/plex-arabic-bold.woff2',
  './assets/fonts/plex-latin-regular.woff2',
  './assets/fonts/plex-latin-bold.woff2',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
];

const INDEX = './questions/index.json';
const absolute = (path) => new URL(path, self.registration.scope).href;
const fresh = (path) => new Request(absolute(path), { cache: 'reload' });

async function questionFiles(response) {
  const { categories } = await response.json();
  return [INDEX, ...categories.flatMap((c) => c.files ?? [c.file]).map((file) => `./questions/${file}`)];
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL.map(fresh));

    const response = await fetch(fresh(INDEX));
    if (!response.ok) throw new Error('question index unavailable');
    const files = await questionFiles(response);
    const questions = await caches.open(QUESTION_CACHE);
    await questions.addAll(files.map(fresh));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith('hazoura-app-') && name !== SHELL_CACHE)
        .map((name) => caches.delete(name)),
    );
    await self.clients.claim();
  })());
});

async function isReady() {
  const shell = await caches.open(SHELL_CACHE);
  const questions = await caches.open(QUESTION_CACHE);
  const index = await questions.match(absolute(INDEX));
  if (!index) return false;
  const files = await questionFiles(index);
  const found = await Promise.all([
    ...SHELL.map((path) => shell.match(absolute(path))),
    ...files.map((path) => questions.match(absolute(path))),
  ]);
  return found.every(Boolean);
}

self.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') self.skipWaiting();
  if (event.data?.type === 'offline-status') {
    event.waitUntil(
      isReady()
        .catch(() => false)
        .then((ready) => event.ports[0]?.postMessage({ ready })),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;

  if (url.pathname.startsWith(new URL('./questions/', self.registration.scope).pathname)) {
    // Answer from the cache at once, then refresh the copy for next time.
    const cache = caches.open(QUESTION_CACHE);
    const network = cache.then(async (store) => {
      const response = await fetch(request, { cache: 'no-cache' });
      if (response.ok) await store.put(request.url, response.clone());
      return response;
    });
    const saved = () => cache.then((store) => store.match(request.url));
    event.respondWith(
      request.cache === 'no-store'
        ? network.catch(async (error) => (await saved()) ?? Promise.reject(error))
        : saved().then((hit) => hit ?? network),
    );
    event.waitUntil(network.catch(() => {}));
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // "/admin" and "/admin/" are the same page.
    const bare = request.mode === 'navigate' && url.pathname === new URL('./admin', self.registration.scope).pathname;
    const hit = await cache.match(bare ? absolute('./admin/') : request, { ignoreSearch: request.mode === 'navigate' });
    if (hit) return hit;
    try {
      return await fetch(request);
    } catch (error) {
      if (request.mode === 'navigate' && url.pathname === new URL(self.registration.scope).pathname) {
        const page = await cache.match(absolute('./index.html'));
        if (page) return page;
      }
      throw error;
    }
  })());
});
