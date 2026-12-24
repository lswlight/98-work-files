// 테스트용 가짜 구글 드라이브 (fetch 흉내). 실제 Drive API 주소와 요청 모양을 그대로 받는다.
export function makeFakeDrive({ token = 'tok' } = {}) {
  const files = new Map(); // id -> { id, name, mimeType, parents, appProperties, trashed, modifiedTime, content }
  let seq = 0;
  let clock = Date.parse('2026-12-24T00:00:00Z');
  const tick = () => new Date((clock += 1000)).toISOString();
  const calls = [];
  const pub = (f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime, appProperties: f.appProperties, trashed: f.trashed });
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

  function matches(f, q) {
    // 앱이 쓰는 검색 조건만 해석: name = '..', mimeType = '..', '..' in parents, trashed = false
    return q.split(' and ').every((c) => {
      let m = c.match(/^name = '(.*)'$/);
      if (m) return f.name === m[1].replace(/\\'/g, "'");
      m = c.match(/^mimeType = '(.*)'$/);
      if (m) return f.mimeType === m[1];
      m = c.match(/^'(.*)' in parents$/);
      if (m) return (f.parents || []).includes(m[1]);
      if (c === 'trashed = false') return !f.trashed;
      throw new Error('모르는 검색: ' + c);
    });
  }

  function parseMultipart(opts) {
    const boundary = opts.headers['Content-Type'].match(/boundary=(.+)$/)[1];
    const parts = opts.body.split('--' + boundary).slice(1, -1).map((p) => {
      const [head, ...rest] = p.replace(/^\r\n/, '').split('\r\n\r\n');
      return { type: head.replace(/^Content-Type: /, ''), body: rest.join('\r\n\r\n').replace(/\r\n$/, '') };
    });
    return { meta: JSON.parse(parts[0].body), content: parts[1].body, contentType: parts[1].type };
  }

  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method || 'GET';
    calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams) });
    if ((opts.headers || {}).Authorization !== 'Bearer ' + token) return json(401, { error: { message: 'Invalid Credentials' } });

    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q');
      const list = [...files.values()].filter((f) => matches(f, q)).map(pub);
      const size = Number(u.searchParams.get('pageSize') || 100);
      const start = Number(u.searchParams.get('pageToken') || 0);
      const page = list.slice(start, start + Math.min(size, 2)); // 일부러 2개씩 나눠서 여러 쪽 넘기기 확인
      const next = start + 2 < list.length ? String(start + 2) : undefined;
      return json(200, { files: page, nextPageToken: next });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(opts.body);
      const f = { id: 'f' + ++seq, name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], appProperties: meta.appProperties, trashed: false, modifiedTime: tick() };
      files.set(f.id, f);
      return json(200, pub(f));
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const { meta, content, contentType } = parseMultipart(opts);
      const f = { id: 'f' + ++seq, name: meta.name, mimeType: meta.mimeType, parents: meta.parents, appProperties: meta.appProperties, trashed: false, modifiedTime: tick(), content, contentType };
      files.set(f.id, f);
      return json(200, pub(f));
    }
    let m = u.pathname.match(/^\/upload\/drive\/v3\/files\/(.+)$/);
    if (m && method === 'PATCH') {
      const f = files.get(decodeURIComponent(m[1]));
      if (!f || f.trashed) return json(404, { error: { message: 'File not found' } });
      if (u.searchParams.get('uploadType') === 'multipart') {
        const { meta, content, contentType } = parseMultipart(opts);
        Object.assign(f, meta, { content, contentType });
      } else {
        f.content = opts.body;
        f.contentType = opts.headers['Content-Type'];
      }
      f.modifiedTime = tick();
      return json(200, pub(f));
    }
    m = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)\/export$/);
    if (m && method === 'GET') {
      const f = files.get(decodeURIComponent(m[1]));
      if (!f) return json(404, { error: { message: 'File not found' } });
      const bytes = new TextEncoder().encode(`EXPORT(${u.searchParams.get('mimeType')}):${f.content}`);
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer };
    }
    m = u.pathname.match(/^\/drive\/v3\/files\/(.+)$/);
    if (m && method === 'DELETE') {
      const id = decodeURIComponent(m[1]);
      if (!files.has(id)) return json(404, { error: { message: 'File not found' } });
      files.delete(id);
      return { ok: true, status: 204, json: async () => null };
    }
    if (m) {
      const f = files.get(decodeURIComponent(m[1]));
      if (!f) return json(404, { error: { message: 'File not found' } });
      if (method === 'GET' && u.searchParams.get('alt') === 'media') {
        return { ok: true, status: 200, text: async () => (typeof f.content === 'string' ? f.content : ''), blob: async () => (f.content instanceof Blob ? f.content : new Blob([f.content || ''], { type: f.mimeType })) };
      }
      if (method === 'GET') return json(200, pub(f));
      if (method === 'PATCH') {
        Object.assign(f, JSON.parse(opts.body));
        f.modifiedTime = tick();
        return json(200, pub(f));
      }
    }
    return json(400, { error: { message: 'unhandled ' + method + ' ' + u.pathname } });
  }
  return { fetchImpl, files, calls, token };
}
