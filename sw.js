// 서비스 워커: 앱 화면 파일을 휴대폰에 보관해서 인터넷이 없어도 앱이 열리게 한다.
// - 이 사이트 파일만 다룬다. 구글 로그인, 드라이브 요청(다른 주소)은 절대 건드리지 않는다.
// - 인터넷이 되면 항상 새 파일을 먼저 받아서 새 버전이 바로 반영된다.
// - 인터넷이 없거나 3초 넘게 느리면 보관해 둔 파일을 쓴다.

const CACHE = 'web-office-v6';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './manifest.webmanifest',
  './js/app.js',
  './js/auth.js',
  './js/blocks.js',
  './js/doc-html.js',
  './js/dom-text.js',
  './js/drive.js',
  './js/editor.js',
  './js/images.js',
  './js/marks.js',
  './js/notion-import.js',
  './js/store.js',
  './js/sync.js',
  './js/zip.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('web-office-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 구글 로그인, 드라이브는 그대로 인터넷으로
  if (!url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const network = fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    });
    try {
      return await Promise.race([network, timeout(3000)]);
    } catch (_) {
      const hit = (await cache.match(req, { ignoreSearch: true })) ||
        (req.mode === 'navigate' ? await cache.match('./index.html') : null);
      if (hit) return hit;
      return network; // 보관본도 없으면 끝까지 인터넷을 기다린다
    }
  })());
});
