// 화면 전체를 묶는 곳: 페이지 목록, 편집기, 저장, 구글 로그인, 드라이브 동기화
import { GOOGLE_CLIENT_ID } from '../config.js';
import { createPage, createBlock, buildTree, searchPages, descendantIds, newId } from './blocks.js';
import { IdbStore } from './store.js';
import { DriveClient } from './drive.js';
import { GoogleAuth } from './auth.js';
import { SyncEngine, isDirty, DOC_QUIET_MS } from './sync.js';
import { Editor } from './editor.js';
import { prepareImage } from './images.js';
import { listZipDeep } from './zip.js';
import { importNotion } from './notion-import.js';

const $ = (sel) => document.querySelector(sel);
const store = new IdbStore();
const auth = new GoogleAuth(GOOGLE_CLIENT_ID);
const drive = new DriveClient({ getToken: () => auth.getToken() });
const engine = new SyncEngine({ store, drive });

const state = {
  pages: new Map(),       // id -> 페이지 (화면에서 쓰는 것)
  lastSaved: new Map(),   // id -> 기기 저장소에 마지막으로 쓴 updatedAt
  pendingSave: new Map(), // id -> 저장 타이머
  currentId: null,
  query: '',
  collapsed: new Set(JSON.parse(localStorage.getItem('wo.collapsed') || '[]')),
  syncTimer: null,
  syncing: false,
  lastSyncOk: 0,
  error: '',
};

// ---------- 이미지 ----------
const imageUrls = new Map(); // 이미지 id → 화면에 쓸 임시 주소

// 사진 고르기 창을 열고(또는 붙여 넣은 사진을 받아) 기기에 저장한다. 드라이브에는 다음 동기화 때 올라간다.
function pickImage(given) {
  const take = async (file) => {
    if (!file) return null;
    const img = await prepareImage(file);
    const id = newId();
    await store.putImage({ id, blob: img.blob, mime: img.mime, w: img.w, h: img.h });
    imageUrls.set(id, URL.createObjectURL(img.blob));
    scheduleSync(1500);
    return { id, w: img.w, h: img.h };
  };
  if (given) return take(given);
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', () => take(input.files && input.files[0]).then(resolve, reject));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

async function imageUrl(id) {
  if (imageUrls.has(id)) return imageUrls.get(id);
  let rec = await store.getImage(id);
  if ((!rec || !rec.blob) && auth.hasValidToken() && navigator.onLine) {
    try {
      rec = await engine.loadImage(id); // 다른 기기에서 넣은 사진은 드라이브에서 받아 온다
    } catch (e) {
      if (e && e.status === 401) auth.expire();
      rec = null;
    }
  }
  if (!rec || !rec.blob) return null;
  const url = URL.createObjectURL(rec.blob);
  imageUrls.set(id, url);
  return url;
}

const editor = new Editor($('#editor'), { onChange: onEdit, images: { pick: pickImage, url: imageUrl } });

// ---------- 시작 ----------
async function start() {
  try {
    await loadFromStore();
  } catch (e) {
    showError('이 브라우저에서 기기 안 저장소를 열지 못했어요: ' + e.message);
    return;
  }
  if (![...state.pages.values()].some((p) => !p.deleted)) {
    const welcome = makeWelcomePage();
    state.pages.set(welcome.id, welcome);
    await savePageNow(welcome);
  }
  const saved = await store.getMeta('currentId');
  const first = livePages().sort((a, b) => a.order - b.order)[0];
  openPage(saved && state.pages.has(saved) && !state.pages.get(saved).deleted ? saved : first.id);
  renderSidebar();
  bindUi();
  updateStatus();
  if (auth.hasValidToken()) syncNow();
}

async function loadFromStore() {
  const all = await store.getAllPages();
  for (const p of all) {
    if (state.pendingSave.has(p.id)) continue; // 저장 대기 중인 건 화면 쪽이 최신
    const mem = state.pages.get(p.id);
    if (mem && mem.updatedAt === p.updatedAt && !!mem.deleted === !!p.deleted) {
      // 내용은 같고 드라이브 정보만 바뀐 경우: 편집 중인 객체를 그대로 둔다
      if (p.drive) mem.drive = p.drive;
      else delete mem.drive;
      state.lastSaved.set(p.id, p.updatedAt);
      continue;
    }
    state.pages.set(p.id, p);
    state.lastSaved.set(p.id, p.updatedAt);
  }
  for (const id of [...state.pages.keys()]) {
    if (!all.some((p) => p.id === id) && !state.pendingSave.has(id)) {
      state.pages.delete(id);
      state.lastSaved.delete(id);
    }
  }
}

function makeWelcomePage() {
  const p = createPage({ title: '시작하기', order: 0 });
  p.localOnly = true;
  const lines = [
    ['paragraph', '여기는 노션처럼 쓰는 나만의 웹오피스예요.'],
    ['h2', '써 보기'],
    ['bullet', '빈 줄에서 "/"를 누르면 제목, 목록, 체크박스 같은 블록을 고를 수 있어요.'],
    ['bullet', '"# "을 치면 제목, "- "를 치면 목록, "[] "를 치면 체크박스가 돼요.'],
    ['todo', '왼쪽 위 "+ 새 페이지"로 페이지를 만들어 보세요.'],
    ['todo', '오른쪽 위 "구글 로그인"을 누르면 내 드라이브의 "웹오피스" 폴더에 저장돼요.'],
    ['paragraph', '이 안내 페이지는 고치지 않으면 드라이브에 올라가지 않아요.'],
  ];
  p.blocks = lines.map(([t, x]) => createBlock(t, x));
  return p;
}

function livePages() {
  return [...state.pages.values()].filter((p) => !p.deleted);
}

// ---------- 편집과 저장 ----------
let docTimer = null;
function onEdit(page, { titleChanged }) {
  page.updatedAt = Date.now();
  delete page.localOnly;
  scheduleSave(page);
  if (titleChanged) renderSidebarSoon();
  scheduleSync();
  // 손을 뗀 지 16초 뒤 한 번 더: Word, PDF 읽기용 사본을 새로 고칠 차례
  clearTimeout(docTimer);
  docTimer = setTimeout(() => scheduleSync(0), DOC_QUIET_MS + 1000);
  updateStatus();
}

function scheduleSave(page) {
  clearTimeout(state.pendingSave.get(page.id));
  state.pendingSave.set(page.id, setTimeout(() => savePageNow(page), 400));
}

async function savePageNow(page) {
  clearTimeout(state.pendingSave.get(page.id));
  state.pendingSave.delete(page.id);
  const stored = await store.getPage(page.id);
  const known = state.lastSaved.get(page.id);
  if (stored && known !== undefined && stored.updatedAt !== known && !page.deleted) {
    // 그 사이 다른 기기의 내용이 내려왔다: 둘 다 남긴다
    const copy = Object.assign({}, page, {
      id: newId(),
      title: (page.title || '제목 없음') + ' (충돌 사본)',
      order: page.order + 0.5,
      updatedAt: Date.now(),
    });
    delete copy.drive;
    await store.putPage(copy);
    state.pages.set(copy.id, copy);
    state.lastSaved.set(copy.id, copy.updatedAt);
    state.pages.set(stored.id, stored);
    state.lastSaved.set(stored.id, stored.updatedAt);
    if (state.currentId === stored.id) editor.load(stored);
    renderSidebar();
    return;
  }
  const toSave = Object.assign({}, page, { drive: stored ? stored.drive : page.drive });
  if (!toSave.drive) delete toSave.drive;
  await store.putPage(toSave);
  page.drive = toSave.drive;
  state.lastSaved.set(page.id, page.updatedAt);
}

async function flushSaves() {
  const ids = [...state.pendingSave.keys()];
  for (const id of ids) {
    const p = state.pages.get(id);
    if (p) await savePageNow(p);
  }
}

// ---------- 페이지 열기, 만들기, 지우기 ----------
function openPage(id) {
  const p = state.pages.get(id);
  if (!p) return;
  state.currentId = id;
  editor.load(p);
  store.setMeta('currentId', id);
  renderSidebar();
  document.body.classList.remove('sidebar-open');
}

async function newPage(parentId = null) {
  const siblings = livePages().filter((p) => (p.parentId || null) === parentId);
  const order = siblings.length ? Math.max(...siblings.map((p) => p.order)) + 1 : 1;
  const p = createPage({ title: '', parentId, order });
  state.pages.set(p.id, p);
  if (parentId) {
    state.collapsed.delete(parentId);
    saveCollapsed();
  }
  await savePageNow(p);
  openPage(p.id);
  editor.titleEl.focus();
  scheduleSync();
}

async function deletePage(id) {
  const p = state.pages.get(id);
  if (!p) return;
  const kids = descendantIds(livePages(), id);
  const msg = `"${p.title || '제목 없음'}" 페이지` + (kids.length ? `와 하위 페이지 ${kids.length}개` : '') +
    '를 지울까요?\n드라이브에 저장된 파일은 드라이브 휴지통으로 가요(30일 안에 되살릴 수 있어요).';
  if (!confirm(msg)) return;
  for (const did of [id, ...kids]) {
    const d = state.pages.get(did);
    if (!d) continue;
    d.deleted = true;
    d.updatedAt = Date.now();
    await savePageNow(d);
  }
  if ([id, ...kids].includes(state.currentId)) {
    const next = livePages().sort((a, b) => a.order - b.order)[0];
    if (next) openPage(next.id);
    else await newPage(null);
  }
  renderSidebar();
  scheduleSync(300);
}

// ---------- 왼쪽 목록 ----------
let sidebarTimer = null;
function renderSidebarSoon() {
  clearTimeout(sidebarTimer);
  sidebarTimer = setTimeout(renderSidebar, 250);
}

function saveCollapsed() {
  localStorage.setItem('wo.collapsed', JSON.stringify([...state.collapsed]));
}

function renderSidebar() {
  const list = $('#page-list');
  list.textContent = '';
  if (state.query) {
    const results = searchPages(livePages(), state.query);
    if (!results.length) {
      const e = document.createElement('div');
      e.className = 'empty';
      e.textContent = '찾는 글이 없어요';
      list.appendChild(e);
    }
    for (const r of results) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'result' + (r.id === state.currentId ? ' active' : '');
      const t = document.createElement('div');
      t.className = 'result-title';
      t.textContent = r.title;
      item.appendChild(t);
      if (r.snippet) {
        const s = document.createElement('div');
        s.className = 'result-snippet';
        s.textContent = r.snippet;
        item.appendChild(s);
      }
      item.addEventListener('click', () => openPage(r.id));
      list.appendChild(item);
    }
    return;
  }
  const draw = (nodes, depth, parentEl) => {
    for (const { page, children } of nodes) {
      const row = document.createElement('div');
      row.className = 'tree-row' + (page.id === state.currentId ? ' active' : '');
      row.style.paddingLeft = 6 + depth * 14 + 'px';

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'tree-toggle';
      const closed = state.collapsed.has(page.id);
      toggle.textContent = children.length ? (closed ? '▸' : '▾') : '•';
      toggle.disabled = !children.length;
      toggle.setAttribute('aria-label', closed ? '펼치기' : '접기');
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        if (closed) state.collapsed.delete(page.id);
        else state.collapsed.add(page.id);
        saveCollapsed();
        renderSidebar();
      });

      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'tree-name';
      name.textContent = page.title || '제목 없음';
      name.addEventListener('click', () => openPage(page.id));

      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'tree-act';
      add.textContent = '+';
      add.title = '하위 페이지 만들기';
      add.setAttribute('aria-label', '하위 페이지 만들기');
      add.addEventListener('click', (e) => {
        e.stopPropagation();
        newPage(page.id);
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'tree-act';
      del.textContent = '🗑';
      del.title = '페이지 지우기';
      del.setAttribute('aria-label', '페이지 지우기');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deletePage(page.id);
      });

      row.append(toggle, name, add, del);
      parentEl.appendChild(row);
      if (children.length && !closed) draw(children, depth + 1, parentEl);
    }
  };
  draw(buildTree(livePages()), 0, list);
}

// ---------- 구글 로그인, 동기화 ----------
function scheduleSync(delay = 2500) {
  if (!auth.hasValidToken()) return;
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(syncNow, delay);
}

async function syncNow() {
  clearTimeout(state.syncTimer);
  if (!auth.hasValidToken()) {
    updateStatus();
    return;
  }
  if (!navigator.onLine) {
    updateStatus();
    return;
  }
  state.syncing = true;
  state.error = '';
  updateStatus();
  try {
    await flushSaves();
    const report = await engine.sync();
    await loadFromStore();
    // 드라이브에 진짜 페이지가 있으면 손대지 않은 안내 페이지는 치운다
    const welcome = livePages().filter((p) => p.localOnly);
    if (welcome.length && livePages().some((p) => !p.localOnly)) {
      for (const w of welcome) {
        await store.deletePage(w.id);
        state.pages.delete(w.id);
      }
    }
    const cur = state.pages.get(state.currentId);
    if (!cur || cur.deleted) {
      const next = livePages().sort((a, b) => a.order - b.order)[0];
      if (next) openPage(next.id);
      else await newPage(null);
    } else if (cur !== editor.page && !state.pendingSave.has(cur.id)) {
      editor.load(cur); // 다른 기기에서 고친 내용이 내려옴
    }
    renderSidebar();
    editor.refreshImages();
    state.lastSyncOk = Date.now();
    if (report.imageError && !state.imageErrorShown) {
      state.imageErrorShown = true;
      toast('사진을 드라이브에 올리지 못했어요. 사진은 이 기기에 있고, 다음 저장 때 다시 올려 볼게요.');
    }
    if (report.docError && !state.docErrorShown) {
      state.docErrorShown = true;
      toast('글은 드라이브에 저장됐지만, Word, PDF 읽기용 사본은 만들지 못했어요. 다음 저장 때 다시 해 볼게요.');
    }
    if (report.conflicts) {
      toast(`두 기기에서 같은 페이지를 고쳐서, 이 기기 내용을 "충돌 사본" 페이지로 남겼어요 (${report.conflicts}개).`);
    }
  } catch (e) {
    if (e && e.status === 401) {
      auth.expire();
      state.error = '';
    } else {
      state.error = e && e.message ? e.message : String(e);
    }
  } finally {
    state.syncing = false;
    updateStatus();
    // 동기화 도중 또 고쳤으면 한 번 더
    if (auth.hasValidToken() && [...state.pages.values()].some((p) => isDirty(p) && !p.localOnly)) {
      if (!state.error) scheduleSync(3000);
    }
  }
}

async function onLoginClick() {
  if (auth.hasValidToken()) {
    if (confirm('로그아웃할까요? 기기 안의 글은 그대로 남아요.')) {
      auth.signOut();
      updateStatus();
    }
    return;
  }
  if (!auth.configured) {
    alert('아직 구글 클라이언트 ID를 넣지 않았어요.\nconfig.js 파일의 GOOGLE_CLIENT_ID에 넣으면 로그인할 수 있어요.\n그 전까지는 이 기기 안에만 저장돼요.');
    return;
  }
  try {
    await auth.signIn();
    updateStatus();
    syncNow();
  } catch (e) {
    toast(e.message);
    updateStatus();
  }
}

function updateStatus() {
  const s = $('#status');
  const btn = $('#login');
  const dirty = [...state.pages.values()].some((p) => isDirty(p) && !p.localOnly) || state.pendingSave.size > 0;
  let text;
  s.className = 'status';
  if (!auth.configured) {
    text = '이 기기에만 저장 중';
  } else if (!auth.hasValidToken()) {
    text = auth.wasSignedIn ? '드라이브 연결이 끊겼어요' : '이 기기에만 저장 중';
    if (auth.wasSignedIn) s.classList.add('warn');
  } else if (!navigator.onLine) {
    text = '인터넷 끊김, 이 기기에 저장됨';
    s.classList.add('warn');
  } else if (state.syncing) {
    text = '드라이브에 저장 중…';
  } else if (state.error) {
    text = '드라이브 저장 실패';
    s.classList.add('err');
    s.title = state.error;
  } else if (dirty) {
    text = '곧 드라이브에 저장';
  } else if (state.lastSyncOk) {
    const d = new Date(state.lastSyncOk);
    text = '드라이브에 저장됨 ' + d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    s.classList.add('ok');
  } else {
    text = '드라이브 연결됨';
  }
  s.textContent = text;
  if (!state.error) s.title = '';
  btn.textContent = auth.hasValidToken() ? '로그아웃' : auth.wasSignedIn ? '다시 연결' : '구글 로그인';
}

// ---------- 노션 가져오기 ----------
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
let importing = false;

function chooseZip() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.addEventListener('change', () => resolve((input.files && input.files[0]) || null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

async function importFromNotion() {
  if (importing) return;
  if (typeof DecompressionStream === 'undefined') {
    alert('이 브라우저는 zip 파일 풀기를 지원하지 않아요. 크롬을 최신 버전으로 바꾼 뒤 해 주세요.');
    return;
  }
  const file = await chooseZip();
  if (!file) return;
  importing = true;
  const status = $('#status');
  const show = (msg) => {
    status.textContent = msg;
    status.className = 'status';
  };
  try {
    show('노션 파일 여는 중…');
    const entries = await listZipDeep(await file.arrayBuffer());
    const { pages, root, stats } = await importNotion(entries, {
      saveImage: async (name, bytes) => {
        const type = IMAGE_TYPES[(name.split('.').pop() || '').toLowerCase()];
        if (!type) return null;
        const img = await prepareImage(new Blob([bytes], { type }));
        const id = newId();
        await store.putImage({ id, blob: img.blob, mime: img.mime, w: img.w, h: img.h });
        return { id, w: img.w, h: img.h };
      },
      onProgress: ({ done, total, stage }) => show(stage === 'images' ? `사진 넣는 중… ${done}/${total}` : `페이지 만드는 중… ${done}/${total}`),
    });
    if (stats.pages === 0) {
      alert('이 zip 파일에서 노션 페이지를 찾지 못했어요. 노션에서 "Markdown & CSV"로 내보낸 파일인지 확인해 주세요.');
      return;
    }
    const tops = livePages().filter((p) => !p.parentId);
    root.order = tops.length ? Math.max(...tops.map((p) => p.order)) + 1 : 1;
    for (const p of pages) {
      state.pages.set(p.id, p);
      await savePageNow(p);
    }
    openPage(root.id);
    let msg = `노션 페이지 ${stats.pages}개를 가져왔어요`;
    if (stats.images) msg += `, 사진 ${stats.images}장`;
    msg += '.';
    if (stats.missingImages) msg += ` 사진 ${stats.missingImages}장은 가져오지 못했어요.`;
    toast(msg);
    scheduleSync(500);
  } catch (e) {
    alert('노션 파일을 가져오지 못했어요: ' + (e && e.message ? e.message : e));
  } finally {
    importing = false;
    updateStatus();
  }
}

// ---------- 그 밖의 화면 ----------
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 6000);
}

function showError(msg) {
  $('#editor').textContent = msg;
}

function bindUi() {
  $('#new-page').addEventListener('click', () => newPage(null));
  $('#import-notion').addEventListener('click', importFromNotion);
  $('#login').addEventListener('click', onLoginClick);
  $('#status').addEventListener('click', () => {
    if (state.error) toast(state.error);
    else if (auth.hasValidToken()) syncNow();
  });
  $('#menu').addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
  $('#scrim').addEventListener('click', () => document.body.classList.remove('sidebar-open'));
  $('#search').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderSidebar();
  });
  window.addEventListener('online', () => {
    updateStatus();
    syncNow();
  });
  window.addEventListener('offline', updateStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncNow();
    else flushSaves();
  });
  window.addEventListener('pagehide', () => flushSaves());
  // 화면을 켜 둔 동안 1분마다 다른 기기 변경 확인
  setInterval(() => {
    if (document.visibilityState === 'visible' && !state.syncing) syncNow();
  }, 60000);
  // 토큰이 끝나면 버튼 글자 바꾸기
  setInterval(updateStatus, 30000);
}

// ---------- 앱으로 설치 (PWA) ----------
function setupInstall() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
  let deferred = null;
  const btn = $('#install');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    btn.hidden = false;
  });
  btn.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    btn.hidden = true;
  });
  window.addEventListener('appinstalled', () => {
    btn.hidden = true;
    toast('홈 화면에 웹오피스 앱을 설치했어요.');
  });
}

setupInstall();
start();
