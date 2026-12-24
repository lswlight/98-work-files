// 기기 안 저장소. 브라우저에서는 IndexedDB, 테스트에서는 메모리.

export class MemoryStore {
  constructor() {
    this.pages = new Map();
    this.meta = new Map();
  }
  async getAllPages() {
    return [...this.pages.values()].map((p) => structuredClone(p));
  }
  async getPage(id) {
    const p = this.pages.get(id);
    return p ? structuredClone(p) : null;
  }
  async putPage(page) {
    this.pages.set(page.id, structuredClone(page));
  }
  async deletePage(id) {
    this.pages.delete(id);
  }
  async getMeta(key) {
    return this.meta.has(key) ? structuredClone(this.meta.get(key)) : undefined;
  }
  async setMeta(key, value) {
    this.meta.set(key, structuredClone(value));
  }
  async getImage(id) {
    return this.images && this.images.has(id) ? { ...this.images.get(id) } : null;
  }
  async putImage(rec) {
    if (!this.images) this.images = new Map();
    this.images.set(rec.id, { ...rec });
  }
  async forgetImageUploads() {
    for (const [id, rec] of this.images || []) this.images.set(id, { ...rec, fileId: undefined });
  }
}

const DB_NAME = 'web-office';
const DB_VERSION = 2;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export class IdbStore {
  constructor(name = DB_NAME) {
    this.name = name;
    this.dbPromise = null;
  }
  open() {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const r = indexedDB.open(this.name, DB_VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
          if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return this.dbPromise;
  }
  async tx(storeName, mode, fn) {
    const db = await this.open();
    const t = db.transaction(storeName, mode);
    const result = await fn(t.objectStore(storeName));
    await new Promise((resolve, reject) => {
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
    return result;
  }
  getAllPages() {
    return this.tx('pages', 'readonly', (s) => req(s.getAll()));
  }
  async getPage(id) {
    return (await this.tx('pages', 'readonly', (s) => req(s.get(id)))) || null;
  }
  putPage(page) {
    return this.tx('pages', 'readwrite', (s) => req(s.put(page)));
  }
  deletePage(id) {
    return this.tx('pages', 'readwrite', (s) => req(s.delete(id)));
  }
  getMeta(key) {
    return this.tx('meta', 'readonly', (s) => req(s.get(key)));
  }
  setMeta(key, value) {
    return this.tx('meta', 'readwrite', (s) => req(s.put(value, key)));
  }
  // 이미지: { id, blob, mime, w, h, fileId? }
  async getImage(id) {
    return (await this.tx('images', 'readonly', (s) => req(s.get(id)))) || null;
  }
  putImage(rec) {
    return this.tx('images', 'readwrite', (s) => req(s.put(rec)));
  }
  async forgetImageUploads() {
    const all = await this.tx('images', 'readonly', (s) => req(s.getAll()));
    for (const rec of all) if (rec.fileId) await this.putImage({ ...rec, fileId: undefined });
  }
}
