// 서비스 워커를 가짜 브라우저 환경에서 돌려 보는 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SCOPE = 'https://lswlight.github.io/98-work-files/';

function setup({ online = true } = {}) {
  const listeners = {};
  const store = new Map();
  const cache = {
    addAll: async (reqs) => { for (const r of reqs) store.set(new URL(r.url, SCOPE).href, 'cached:' + r.url); },
    put: async (req, res) => { store.set(req.url, 'cached-new:' + (await res.text())); },
    match: async (req) => {
      const u = new URL(typeof req === 'string' ? req : req.url, SCOPE);
      u.search = '';
      const v = store.get(u.href);
      return v ? { fromCache: v } : undefined;
    },
  };
  const net = { online, calls: [] };
  const ctx = {
    self: {
      location: new URL(SCOPE + 'sw.js'),
      registration: { scope: SCOPE },
      addEventListener: (t, f) => (listeners[t] = f),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: { open: async () => cache, keys: async () => ['web-office-old', 'web-office-v1', 'other'], delete: async (k) => net.calls.push('delete:' + k) },
    Request: class { constructor(u) { this.url = new URL(u, SCOPE).href; } },
    fetch: async (req) => {
      net.calls.push(req.url);
      if (!net.online) throw new TypeError('offline');
      return { ok: true, type: 'basic', clone() { return { text: async () => 'net:' + req.url }; }, body: 'net:' + req.url };
    },
    URL, setTimeout, Promise,
  };
  vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  return { listeners, store, net };
}

async function run(listener, event) {
  let p;
  event.waitUntil = (x) => (p = x);
  event.respondWith = (x) => (p = x);
  listener(event);
  return p;
}

test('설치하면 앱 화면 파일을 보관한다', async () => {
  const { listeners, store } = setup();
  await run(listeners.install, {});
  assert.ok(store.has(SCOPE + 'index.html'));
  assert.ok(store.has(SCOPE + 'js/app.js'));
  assert.ok(store.has(SCOPE));
});

test('옛 보관본만 지우고 다른 건 둔다', async () => {
  const { listeners, net } = setup();
  await run(listeners.activate, {});
  assert.deepEqual(net.calls, ['delete:web-office-old']);
});

test('인터넷이 되면 새 파일을 받는다', async () => {
  const { listeners } = setup();
  await run(listeners.install, {});
  const res = await run(listeners.fetch, { request: { method: 'GET', url: SCOPE + 'js/app.js', mode: 'no-cors' } });
  assert.equal(res.body, 'net:' + SCOPE + 'js/app.js');
});

test('인터넷이 없으면 보관본으로 앱이 열린다', async () => {
  const { listeners } = setup({ online: false });
  await run(listeners.install, {});
  const page = await run(listeners.fetch, { request: { method: 'GET', url: SCOPE + '?utm=1', mode: 'navigate' } });
  assert.match(page.fromCache, /cached/);
  const js = await run(listeners.fetch, { request: { method: 'GET', url: SCOPE + 'js/editor.js', mode: 'cors' } });
  assert.match(js.fromCache, /editor\.js/);
});

test('구글 로그인, 드라이브 요청과 저장 요청은 건드리지 않는다', async () => {
  const { listeners } = setup();
  for (const url of ['https://www.googleapis.com/drive/v3/files', 'https://accounts.google.com/gsi/client']) {
    let used = false;
    listeners.fetch({ request: { method: 'GET', url }, respondWith: () => (used = true) });
    assert.equal(used, false, url);
  }
  let used = false;
  listeners.fetch({ request: { method: 'POST', url: SCOPE + 'x' }, respondWith: () => (used = true) });
  assert.equal(used, false);
  listeners.fetch({ request: { method: 'GET', url: 'https://lswlight.github.io/other-repo/' }, respondWith: () => (used = true) });
  assert.equal(used, false);
});
