// 구글 드라이브 REST API(v3)를 직접 부르는 작은 클라이언트.
// 권한은 drive.file(이 앱이 만든 파일만)이라 드라이브의 다른 파일은 보지도, 건드리지도 못한다.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,modifiedTime,appProperties,trashed';

export class DriveError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function q(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

export class DriveClient {
  // getToken: 접근 토큰을 돌려주는 함수, fetchImpl: 테스트 때 바꿔 끼우는 fetch
  constructor({ getToken, fetchImpl } = {}) {
    this.getToken = getToken;
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
  }

  async call(url, opts = {}) {
    const token = await this.getToken();
    if (!token) throw new DriveError(401, '로그인이 필요해요');
    const headers = Object.assign({ Authorization: 'Bearer ' + token }, opts.headers || {});
    const res = await this.fetch(url, Object.assign({}, opts, { headers }));
    if (!res.ok) {
      let msg = '드라이브 오류 ' + res.status;
      try {
        const j = await res.json();
        if (j && j.error && j.error.message) msg += ': ' + j.error.message;
      } catch (_) { /* 본문 없음 */ }
      throw new DriveError(res.status, msg);
    }
    if (res.status === 204) return null;
    return opts.raw ? res.text() : res.json();
  }

  async findFolder(name) {
    const query = `name = ${q(name)} and mimeType = ${q(FOLDER_MIME)} and trashed = false`;
    const url = `${API}/files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(' + FILE_FIELDS + ')')}&spaces=drive&pageSize=10`;
    const j = await this.call(url);
    return j.files && j.files.length ? j.files[0] : null;
  }

  createFolder(name) {
    return this.call(`${API}/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
    });
  }

  async ensureFolder(name) {
    return (await this.findFolder(name)) || (await this.createFolder(name));
  }

  async listFolder(folderId) {
    const query = `${q(folderId)} in parents and trashed = false`;
    const files = [];
    let pageToken = '';
    do {
      const url =
        `${API}/files?q=${encodeURIComponent(query)}` +
        `&fields=${encodeURIComponent('nextPageToken,files(' + FILE_FIELDS + ')')}` +
        `&spaces=drive&pageSize=1000` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
      const j = await this.call(url);
      files.push(...(j.files || []));
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  async getFile(fileId) {
    try {
      return await this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`);
    } catch (e) {
      if (e && e.status === 404) return null;
      throw e;
    }
  }

  async downloadJson(fileId) {
    const text = await this.call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, { raw: true });
    return JSON.parse(text);
  }

  createJsonFile({ folderId, name, appProperties, data }) {
    const boundary = 'wo' + Math.random().toString(36).slice(2);
    const meta = { name, parents: [folderId], mimeType: 'application/json', appProperties };
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(data)}\r\n` +
      `--${boundary}--`;
    return this.call(`${UPLOAD}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  updateJsonFile(fileId, data) {
    return this.call(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(data),
    });
  }

  // 완전 삭제가 아니라 드라이브 휴지통으로 보낸다 (30일 동안 되살릴 수 있음)
  trashFile(fileId) {
    return this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ trashed: true }),
    });
  }
}
