// 기기 안 저장소와 구글 드라이브를 맞추는 일.
// 규칙: 페이지 1개 = 드라이브 JSON 파일 1개 ("웹오피스" 폴더 안).
//  - 기기에서 고친 페이지(dirty)만 올린다.
//  - 드라이브 쪽이 더 새로우면 받아 온다.
//  - 양쪽 다 바뀌었으면 하나도 지우지 않고 기기 쪽을 "충돌 사본" 페이지로 남긴다.

import { sanitizePage, pageForUpload, newId } from './blocks.js';
import { pageToHtml, docName } from './doc-html.js';

export const FOLDER_NAME = '웹오피스';
const FILE_PREFIX = 'page-';
export const DOCS_FOLDER_NAME = '읽기용 문서';
// 고치는 중에는 구글 문서를 계속 새로 만들지 않고, 15초 동안 손을 안 대면 그때 고친다
export const DOC_QUIET_MS = 15000;

export function isDirty(page) {
  if (page.localOnly && !page.deleted) return false; // 손대지 않은 안내 페이지는 올리지 않는다
  if (page.deleted) return true;
  if (!page.drive || !page.drive.fileId) return true;
  return page.updatedAt > (page.drive.syncedUpdatedAt || 0);
}

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export class SyncEngine {
  constructor({ store, drive, now = () => Date.now(), folderName = FOLDER_NAME }) {
    this.store = store;
    this.drive = drive;
    this.now = now;
    this.folderName = folderName;
    this.running = null;
  }

  // 드라이브 "웹오피스" 폴더. 누가 폴더를 지웠거나 휴지통에 넣었으면
  // 기기 안 글을 지우지 않고, 새 폴더에 전부 다시 올린다.
  async folderId() {
    let id = await this.store.getMeta('folderId');
    if (id) {
      const f = await this.drive.getFile(id);
      if (f && !f.trashed) return id;
      await this.forgetDrive();
      id = null;
    }
    const f = await this.drive.ensureFolder(this.folderName);
    await this.store.setMeta('folderId', f.id);
    return f.id;
  }

  async forgetDrive() {
    await this.store.setMeta('folderId', null);
    await this.store.setMeta('docsFolderId', null);
    for (const p of await this.store.getAllPages()) {
      if (p.drive) {
        delete p.drive;
        await this.store.putPage(p);
      }
    }
  }

  // 같은 때 두 번 돌지 않게 한 번에 하나만
  sync() {
    if (!this.running) {
      this.running = this._syncWithRetry().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  async _syncWithRetry() {
    try {
      return await this._sync();
    } catch (e) {
      // 폴더가 지워졌으면 폴더를 새로 찾거나 만든 뒤 한 번 더
      if (e && e.status === 404) {
        await this.store.setMeta('folderId', null);
        return this._sync();
      }
      throw e;
    }
  }

  async _sync() {
    const report = { downloaded: 0, uploaded: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0 };
    const folderId = await this.folderId();
    const remoteFiles = (await this.drive.listFolder(folderId)).filter(
      (f) => f.name && f.name.startsWith(FILE_PREFIX) && f.appProperties && f.appProperties.pageId
    );
    const remoteById = new Map(remoteFiles.map((f) => [f.appProperties.pageId, f]));
    const remoteFileIds = new Set(remoteFiles.map((f) => f.id));

    // 1) 드라이브 쪽 변화 받아 오기
    for (const file of remoteFiles) {
      const pageId = file.appProperties.pageId;
      const local = await this.store.getPage(pageId);
      const remoteMs = Date.parse(file.modifiedTime) || 0;
      if (local && local.deleted) continue; // 아래 올리기 단계에서 드라이브 휴지통으로
      if (local && local.drive && local.drive.fileId === file.id && remoteMs <= (local.drive.modifiedTime || 0)) {
        continue; // 드라이브 쪽은 그대로
      }
      let remotePage;
      try {
        remotePage = sanitizePage(await this.drive.downloadJson(file.id));
      } catch (e) {
        if (e && e.status) throw e;
        continue; // 깨진 파일은 건너뛴다 (드라이브 파일은 그대로 둠)
      }
      remotePage.id = pageId;
      remotePage.drive = { fileId: file.id, modifiedTime: remoteMs, syncedUpdatedAt: remotePage.updatedAt };
      const sameContent = local && local.updatedAt === remotePage.updatedAt &&
        JSON.stringify(local.blocks) === JSON.stringify(remotePage.blocks) && local.title === remotePage.title;
      if (local && isDirty(local) && !sameContent) {
        // 양쪽 다 바뀜: 기기 쪽 내용을 새 페이지로 살려 둔다
        const copy = Object.assign({}, local, {
          id: newId(),
          title: (local.title || '제목 없음') + ` (충돌 사본 ${stamp(this.now())})`,
          order: local.order + 0.5,
          updatedAt: this.now(),
        });
        delete copy.drive;
        await this.store.putPage(copy);
        report.conflicts++;
      }
      await this.store.putPage(remotePage);
      report.downloaded++;
    }

    // 2) 다른 기기에서 지운 페이지는 이 기기에서도 지운다 (고친 게 없을 때만)
    const locals = await this.store.getAllPages();
    for (const p of locals) {
      if (p.deleted) continue;
      if (p.drive && p.drive.fileId && !remoteFileIds.has(p.drive.fileId) && !remoteById.has(p.id)) {
        if (isDirty(p)) {
          delete p.drive; // 고친 내용이 있으면 새 파일로 다시 올린다
          await this.store.putPage(p);
        } else {
          await this.store.deletePage(p.id);
          report.deletedLocal++;
        }
      }
    }

    // 3) 기기에서 바뀐 것 올리기
    for (const p of await this.store.getAllPages()) {
      if (!isDirty(p)) continue;
      if (p.deleted) {
        const fileId = (p.drive && p.drive.fileId) || (remoteById.get(p.id) || {}).id;
        if (fileId) {
          try {
            await this.drive.trashFile(fileId);
          } catch (e) {
            if (!e || e.status !== 404) throw e;
          }
          report.deletedRemote++;
        }
        await this.store.deletePage(p.id);
        continue;
      }
      const uploadedVersion = p.updatedAt;
      const data = pageForUpload(p);
      const known = (p.drive && p.drive.fileId) || (remoteById.get(p.id) || {}).id;
      let file;
      if (known) {
        try {
          file = await this.drive.updateJsonFile(known, data);
        } catch (e) {
          if (!e || e.status !== 404) throw e;
          file = null;
        }
      }
      if (!file) {
        file = await this.drive.createJsonFile({
          folderId,
          name: `${FILE_PREFIX}${p.id}.json`,
          appProperties: { pageId: p.id },
          data,
        });
      }
      // 올리는 동안 또 고쳤을 수 있으니 최신 것을 다시 읽어 동기화 정보만 붙인다
      const latest = (await this.store.getPage(p.id)) || p;
      latest.drive = {
        fileId: file.id,
        modifiedTime: Date.parse(file.modifiedTime) || this.now(),
        syncedUpdatedAt: uploadedVersion,
      };
      await this.store.putPage(latest);
      report.uploaded++;
    }

    // 4) 구글 문서 읽기용 사본 맞추기 (실패해도 글 저장에는 영향 없음)
    try {
      Object.assign(report, await this._syncDocs(folderId));
    } catch (e) {
      if (e && e.status === 401) throw e;
      report.docError = (e && e.message) || String(e);
    }

    await this.store.setMeta('lastSync', this.now());
    return report;
  }

  async docsFolderId(folderId) {
    let id = await this.store.getMeta('docsFolderId');
    if (id) {
      const f = await this.drive.getFile(id);
      if (f && !f.trashed) return id;
    }
    const f = await this.drive.ensureFolder(DOCS_FOLDER_NAME, folderId);
    await this.store.setMeta('docsFolderId', f.id);
    return f.id;
  }

  // 페이지마다 구글 문서 1개. 문서의 appProperties에 페이지 id와 버전(updatedAt)을 적어 두고,
  // 버전이 다르면 내용을 새로 고친다. 어느 기기에서 해도 같은 문서를 고친다.
  async _syncDocs(folderId) {
    const out = { docsWritten: 0, docsTrashed: 0, docsWaiting: 0 };
    const docsFolder = await this.docsFolderId(folderId);
    const docs = (await this.drive.listFolder(docsFolder)).filter(
      (f) => f.appProperties && f.appProperties.kind === 'doc' && f.appProperties.pageId
    );
    const byPage = new Map();
    for (const d of docs) {
      const pid = d.appProperties.pageId;
      if (!byPage.has(pid)) byPage.set(pid, d);
      else {
        await this.drive.trashFile(d.id); // 같은 페이지 사본이 둘이면 하나만 남긴다
        out.docsTrashed++;
      }
    }
    const pages = (await this.store.getAllPages()).filter((p) => !p.deleted);
    const livePageIds = new Set(pages.map((p) => p.id));
    for (const p of pages) {
      if (p.localOnly || isDirty(p)) continue; // 드라이브에 올라간 내용만 문서로
      const v = String(p.updatedAt);
      const doc = byPage.get(p.id);
      if (doc && doc.appProperties.v === v) continue;
      if (this.now() - p.updatedAt < DOC_QUIET_MS) {
        out.docsWaiting++;
        continue;
      }
      const payload = { name: docName(p), html: pageToHtml(p), appProperties: { kind: 'doc', pageId: p.id, v } };
      let done = false;
      if (doc) {
        try {
          await this.drive.updateDoc(doc.id, payload);
          done = true;
        } catch (e) {
          if (!e || e.status !== 404) throw e;
        }
      }
      if (!done) await this.drive.createDoc(Object.assign({ folderId: docsFolder }, payload));
      out.docsWritten++;
    }
    for (const [pid, doc] of byPage) {
      if (!livePageIds.has(pid)) {
        try {
          await this.drive.trashFile(doc.id); // 지운 페이지의 사본은 휴지통으로
          out.docsTrashed++;
        } catch (e) {
          if (!e || e.status !== 404) throw e;
        }
      }
    }
    return out;
  }
}
