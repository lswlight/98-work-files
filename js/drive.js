// 구글 드라이브 REST API(v3)를 직접 부르는 작은 클라이언트.
// 권한은 drive.file(이 앱이 만든 파일만)이라 드라이브의 다른 파일은 보지도, 건드리지도 못한다.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const DOC_MIME = 'application/vnd.google-apps.document';
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const PDF_MIME = 'application/pdf';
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
    if (opts.raw === 'buffer') return res.arrayBuffer();
    if (opts.raw === 'blob') return res.blob();
    return opts.raw ? res.text() : res.json();
  }

  async findFolder(name, parentId = null) {
    let query = `name = ${q(name)} and mimeType = ${q(FOLDER_MIME)} and trashed = false`;
    if (parentId) query += ` and ${q(parentId)} in parents`;
    const url = `${API}/files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(' + FILE_FIELDS + ')')}&spaces=drive&pageSize=10`;
    const j = await this.call(url);
    return j.files && j.files.length ? j.files[0] : null;
  }

  createFolder(name, parentId = null) {
    const meta = { name, mimeType: FOLDER_MIME };
    if (parentId) meta.parents = [parentId];
    return this.call(`${API}/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(meta),
    });
  }

  async ensureFolder(name, parentId = null) {
    return (await this.findFolder(name, parentId)) || (await this.createFolder(name, parentId));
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

  // HTML을 올리면 드라이브가 구글 문서로 바꿔 준다 (읽기용 사본)
  createDoc({ folderId, name, html, appProperties }) {
    return this._multipart('POST', `${UPLOAD}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
      { name, parents: [folderId], mimeType: DOC_MIME, appProperties }, html);
  }

  updateDoc(fileId, { name, html, appProperties }) {
    return this._multipart('PATCH', `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
      { name, appProperties }, html);
  }

  _multipart(method, url, meta, html) {
    const boundary = 'wo' + Math.random().toString(36).slice(2);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n` +
      `--${boundary}--`;
    return this.call(url, { method, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  }

  downloadBlob(fileId) {
    return this.call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, { raw: 'blob' });
  }

  // 구글 문서를 Word(.docx)나 PDF로 받아 온다
  exportFile(fileId, mimeType) {
    return this.call(`${API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(mimeType)}`, { raw: 'buffer' });
  }

  // 빈 파일을 이름, 폴더, 표시(appProperties)와 함께 만든다. 내용은 uploadBytes로 넣는다.
  createFileMeta({ folderId, name, mimeType, appProperties }) {
    return this.call(`${API}/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name, mimeType, parents: [folderId], appProperties }),
    });
  }

  uploadBytes(fileId, bytes, mimeType) {
    return this.call(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': mimeType },
      body: bytes,
    });
  }

  updateMeta(fileId, meta) {
    return this.call(`${API}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(meta),
    });
  }

  // 앱이 잠깐 만든 변환용 파일만 완전히 지울 때 쓴다 (사람이 볼 파일은 trashFile)
  deleteFile(fileId) {
    return this.call(`${API}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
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
