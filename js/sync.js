// 기기 안 저장소와 구글 드라이브를 맞추는 일.
// 규칙: 페이지 1개 = 드라이브 JSON 파일 1개 ("웹오피스" 폴더 안).
//  - 기기에서 고친 페이지(dirty)만 올린다.
//  - 드라이브 쪽이 더 새로우면 받아 온다.
//  - 양쪽 다 바뀌었으면 하나도 지우지 않고 기기 쪽을 "충돌 사본" 페이지로 남긴다.

import { sanitizePage, pageForUpload, newId, imageIdsOf, isImageId } from './blocks.js';
import { blobToDataUri, extFor } from './images.js';
import { pageToHtml, docName } from './doc-html.js';
import { DOCX_MIME, PDF_MIME } from './drive.js';

export const FOLDER_NAME = '웹오피스';
const FILE_PREFIX = 'page-';
export const DOCS_FOLDER_NAME = '읽기용 문서';
export const IMAGES_FOLDER_NAME = '이미지';
// 어느 페이지에도 안 쓰이는 이미지는 하루가 지나야 휴지통으로 (다른 기기가 막 올리는 중일 수 있어서)
export const IMAGE_ORPHAN_MS = 24 * 60 * 60 * 1000;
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
    await this.store.setMeta('imagesFolderId', null);
    await this.store.setMeta('imageIndex', {});
    if (this.store.forgetImageUploads) await this.store.forgetImageUploads();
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

    // 2.5) 새 이미지를 먼저 올린다 (페이지에는 이미지 id만 있으니, 다른 기기가 받아 갈 수 있게)
    let imagesFolder = null;
    try {
      imagesFolder = await this.imagesFolderId(folderId);
      Object.assign(report, await this._uploadImages(imagesFolder));
    } catch (e) {
      if (e && e.status === 401) throw e;
      report.imageError = (e && e.message) || String(e);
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

    // 3.5) 어느 페이지에도 안 쓰는 이미지 치우기
    if (imagesFolder) {
      try {
        report.imagesTrashed = await this._cleanImages(imagesFolder);
      } catch (e) {
        if (e && e.status === 401) throw e;
      }
    }

    // 4) Word, PDF 읽기용 사본 맞추기 (실패해도 글 저장에는 영향 없음)
    try {
      Object.assign(report, await this._syncDocs(folderId));
    } catch (e) {
      if (e && e.status === 401) throw e;
      report.docError = (e && e.message) || String(e);
    }

    await this.store.setMeta('lastSync', this.now());
    return report;
  }

  async imagesFolderId(folderId) {
    let id = await this.store.getMeta('imagesFolderId');
    if (id) {
      const f = await this.drive.getFile(id);
      if (f && !f.trashed) return id;
    }
    const f = await this.drive.ensureFolder(IMAGES_FOLDER_NAME, folderId);
    await this.store.setMeta('imagesFolderId', f.id);
    await this.store.setMeta('imageIndex', {});
    return f.id;
  }

  async _listImages(imagesFolder) {
    const files = (await this.drive.listFolder(imagesFolder)).filter(
      (f) => f.appProperties && f.appProperties.kind === 'image' && isImageId(f.appProperties.imageId)
    );
    const index = {};
    for (const f of files) if (!index[f.appProperties.imageId]) index[f.appProperties.imageId] = f.id;
    await this.store.setMeta('imageIndex', index); // 다른 기기 이미지를 받을 때 쓰는 목록 (이미지 id → 드라이브 파일)
    return { files, index };
  }

  async _uploadImages(imagesFolder) {
    const out = { imagesUploaded: 0 };
    const { index } = await this._listImages(imagesFolder);
    const used = imageIdsOf(await this.store.getAllPages());
    for (const id of used) {
      if (index[id]) continue;
      const rec = this.store.getImage ? await this.store.getImage(id) : null;
      if (!rec || !rec.blob) continue; // 이 기기에 없는 이미지는 다른 기기가 올린다
      const f = await this.drive.createFileMeta({
        folderId: imagesFolder,
        name: `img-${id}.${extFor(rec.mime)}`,
        mimeType: rec.mime,
        appProperties: { kind: 'image', imageId: id },
      });
      await this.drive.uploadBytes(f.id, rec.blob, rec.mime);
      index[id] = f.id;
      await this.store.putImage({ ...rec, fileId: f.id });
      out.imagesUploaded++;
    }
    await this.store.setMeta('imageIndex', index);
    return out;
  }

  async _cleanImages(imagesFolder) {
    const { files } = await this._listImages(imagesFolder);
    const used = imageIdsOf(await this.store.getAllPages());
    let n = 0;
    for (const f of files) {
      const age = this.now() - (Date.parse(f.modifiedTime) || this.now());
      if (!used.has(f.appProperties.imageId) && age > IMAGE_ORPHAN_MS) {
        await this.trashQuiet(f.id);
        n++;
      }
    }
    return n;
  }

  // 이미지를 기기에서 찾고, 없으면 드라이브에서 받아 기기에 보관한다
  async loadImage(id) {
    const rec = this.store.getImage ? await this.store.getImage(id) : null;
    if (rec && rec.blob) return rec;
    const index = (await this.store.getMeta('imageIndex')) || {};
    if (!index[id]) return null;
    const blob = await this.drive.downloadBlob(index[id]);
    const got = { id, blob, mime: blob.type || 'image/jpeg', w: 0, h: 0, fileId: index[id] };
    await this.store.putImage(got);
    return got;
  }

  async imagesForHtml(page) {
    const map = new Map();
    for (const b of page.blocks || []) {
      if (b.type !== 'image' || !b.image || map.has(b.image.id)) continue;
      try {
        const rec = await this.loadImage(b.image.id);
        if (rec) map.set(b.image.id, { src: await blobToDataUri(rec.blob, rec.mime), w: b.image.w || rec.w, h: b.image.h || rec.h });
      } catch (e) {
        if (e && e.status === 401) throw e;
      }
    }
    return map;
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

  // 페이지마다 Word(.docx)와 PDF 사본 1개씩 ("읽기용 문서" 폴더).
  // 만드는 법: 페이지를 HTML로 바꿔 드라이브에 임시 구글 문서로 올리고, 그것을 Word와 PDF로 받아서
  // 사본 파일에 넣은 뒤 임시 문서는 지운다. 사본의 appProperties에 페이지 id와 버전(updatedAt)을 적어 두고
  // 버전이 다를 때만 다시 만든다. 어느 기기에서 해도 같은 파일을 고친다.
  async _syncDocs(folderId) {
    const out = { docsWritten: 0, docsTrashed: 0, docsWaiting: 0 };
    const docsFolder = await this.docsFolderId(folderId);
    const files = (await this.drive.listFolder(docsFolder)).filter((f) => f.appProperties && f.appProperties.kind);
    const have = { docx: new Map(), pdf: new Map() };
    for (const f of files) {
      const { kind, pageId } = f.appProperties;
      if (kind === 'tmp') {
        await this.drive.deleteFile(f.id).catch(() => {}); // 전에 끝나지 못한 임시 문서
        continue;
      }
      if (kind === 'doc') {
        await this.trashQuiet(f.id); // 예전 구글 문서 사본은 Word, PDF로 바꾸면서 치운다
        out.docsTrashed++;
        continue;
      }
      if (!have[kind] || !pageId) continue;
      if (!have[kind].has(pageId)) have[kind].set(pageId, f);
      else {
        await this.trashQuiet(f.id); // 같은 페이지 사본이 둘이면 하나만 남긴다
        out.docsTrashed++;
      }
    }
    const pages = (await this.store.getAllPages()).filter((p) => !p.deleted);
    const livePageIds = new Set(pages.map((p) => p.id));
    for (const p of pages) {
      if (p.localOnly || isDirty(p)) continue; // 드라이브에 올라간 내용만 사본으로
      const v = String(p.updatedAt);
      const docx = have.docx.get(p.id);
      const pdf = have.pdf.get(p.id);
      const fresh = (f) => f && f.appProperties.v === v;
      if (fresh(docx) && fresh(pdf)) continue;
      if (this.now() - p.updatedAt < DOC_QUIET_MS) {
        out.docsWaiting++;
        continue;
      }
      const tmp = await this.drive.createDoc({
        folderId: docsFolder,
        name: '변환 중 (곧 지워져요)',
        html: pageToHtml(p, { images: await this.imagesForHtml(p) }),
        appProperties: { kind: 'tmp', pageId: p.id },
      });
      try {
        const name = docName(p);
        if (!fresh(docx)) {
          const bytes = await this.drive.exportFile(tmp.id, DOCX_MIME);
          await this.putCopy(docsFolder, docx, { kind: 'docx', pageId: p.id, v }, name + '.docx', DOCX_MIME, bytes);
          out.docsWritten++;
        }
        if (!fresh(pdf)) {
          const bytes = await this.drive.exportFile(tmp.id, PDF_MIME);
          await this.putCopy(docsFolder, pdf, { kind: 'pdf', pageId: p.id, v }, name + '.pdf', PDF_MIME, bytes);
          out.docsWritten++;
        }
      } finally {
        await this.drive.deleteFile(tmp.id).catch(() => {});
      }
    }
    for (const kind of ['docx', 'pdf']) {
      for (const [pid, f] of have[kind]) {
        if (!livePageIds.has(pid)) {
          await this.trashQuiet(f.id); // 지운 페이지의 사본은 휴지통으로
          out.docsTrashed++;
        }
      }
    }
    return out;
  }

  // 사본 파일 하나를 만들거나 고친다. 내용을 먼저 넣고, 버전 표시는 맨 나중에 바꾼다(중간에 끊기면 다음에 다시).
  async putCopy(folderId, existing, appProperties, name, mimeType, bytes) {
    let id = existing && existing.id;
    if (id) {
      try {
        await this.drive.uploadBytes(id, bytes, mimeType);
      } catch (e) {
        if (!e || e.status !== 404) throw e;
        id = null;
      }
    }
    if (!id) {
      const f = await this.drive.createFileMeta({ folderId, name, mimeType, appProperties: { kind: appProperties.kind, pageId: appProperties.pageId } });
      id = f.id;
      await this.drive.uploadBytes(id, bytes, mimeType);
    }
    await this.drive.updateMeta(id, { name, appProperties });
  }

  async trashQuiet(fileId) {
    try {
      await this.drive.trashFile(fileId);
    } catch (e) {
      if (!e || e.status !== 404) throw e;
    }
  }
}
