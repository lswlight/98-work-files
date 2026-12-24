// 블록과 페이지를 다루는 순수 함수 모음 (화면, 저장소와 상관없음)
import { sanitizeRuns, normalize, runsText, hasMarks } from './marks.js';

export const BLOCK_TYPES = {
  paragraph: { label: '텍스트', words: ['text', 'p', '글', '본문'] },
  h1: { label: '제목 1', words: ['h1', 'heading', '제목', '큰제목'] },
  h2: { label: '제목 2', words: ['h2', 'heading', '제목', '중간제목'] },
  h3: { label: '제목 3', words: ['h3', 'heading', '제목', '작은제목'] },
  bullet: { label: '글머리 목록', words: ['bullet', 'list', 'ul', '목록', '글머리'] },
  numbered: { label: '번호 목록', words: ['number', 'ol', 'list', '번호', '목록'] },
  todo: { label: '할 일 체크박스', words: ['todo', 'check', '체크', '할일', '할 일'] },
  quote: { label: '인용', words: ['quote', '인용'] },
  code: { label: '코드', words: ['code', '코드'] },
  divider: { label: '구분선', words: ['divider', 'hr', 'line', '구분선', '선'] },
  table: { label: '표', words: ['table', '표', '테이블', '엑셀'] },
  image: { label: '이미지', words: ['image', 'img', 'photo', '이미지', '사진', '그림'] },
};

export const LIST_TYPES = new Set(['bullet', 'numbered', 'todo']);

export function newId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export const TABLE_MAX_ROWS = 100;
export const TABLE_MAX_COLS = 20;

export function emptyRows(rows = 3, cols = 3) {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
}

export function createBlock(type = 'paragraph', text = '') {
  const b = { id: newId(), type: BLOCK_TYPES[type] ? type : 'paragraph', text: String(text) };
  if (b.type === 'todo') b.checked = false;
  if (b.type === 'table') {
    b.text = '';
    b.rows = emptyRows();
    b.header = true; // 첫 줄을 굵게(제목 줄)
  }
  return b;
}

// ---------- 표 ----------
// 표는 rows: [[칸, 칸, ...], ...] 모양. 모든 줄의 칸 수가 같게 유지한다.
// 칸 하나는 서식 없는 글(문자열)이거나, 서식이 있으면 서식 조각 목록(본문 runs와 같은 모양)이다.
export function cellText(cell) {
  if (typeof cell === 'string') return cell;
  return Array.isArray(cell) ? runsText(cell) : '';
}

export function cellRuns(cell) {
  if (Array.isArray(cell)) return normalize(cell);
  const t = cellText(cell);
  return t ? [{ t }] : [];
}

export function makeCell(runs) {
  const n = normalize(runs);
  return n.some(hasMarks) ? n : runsText(n);
}

function cleanCell(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    const runs = c.filter((r) => r && typeof r === 'object' && typeof r.t === 'string');
    const text = runs.map((r) => r.t).join('');
    return sanitizeRuns(runs, text) || text;
  }
  return c == null ? '' : String(c);
}

export function cleanRows(rows) {
  let r = Array.isArray(rows) ? rows.filter(Array.isArray).slice(0, TABLE_MAX_ROWS) : [];
  r = r.map((row) => row.slice(0, TABLE_MAX_COLS).map(cleanCell));
  const cols = Math.max(1, ...r.map((row) => row.length));
  if (!r.length) r = [['']];
  return r.map((row) => row.concat(Array(cols - row.length).fill('')));
}

export function addRow(rows, at = rows.length) {
  if (rows.length >= TABLE_MAX_ROWS) return rows;
  const cols = rows[0] ? rows[0].length : 1;
  const out = rows.map((r) => r.slice());
  out.splice(Math.max(0, Math.min(at, out.length)), 0, Array(cols).fill(''));
  return out;
}

export function addCol(rows, at) {
  if ((rows[0] || []).length >= TABLE_MAX_COLS) return rows;
  return rows.map((r) => {
    const n = r.slice();
    n.splice(at === undefined ? n.length : Math.max(0, Math.min(at, n.length)), 0, '');
    return n;
  });
}

export function removeRow(rows, at) {
  if (rows.length <= 1) return rows;
  const out = rows.map((r) => r.slice());
  out.splice(Math.max(0, Math.min(at, out.length - 1)), 1);
  return out;
}

export function removeCol(rows, at) {
  if ((rows[0] || []).length <= 1) return rows;
  return rows.map((r) => {
    const n = r.slice();
    n.splice(Math.max(0, Math.min(at, n.length - 1)), 1);
    return n;
  });
}

// 엑셀, 구글 시트에서 복사한 글(칸은 탭, 줄은 줄바꿈)을 (r, c) 칸부터 채운다. 모자라면 표를 늘린다.
export function pasteGrid(rows, r, c, text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
  let out = rows.map((row) => row.slice());
  while (out.length < Math.min(TABLE_MAX_ROWS, r + lines.length)) out = addRow(out);
  const needCols = Math.min(TABLE_MAX_COLS, c + Math.max(...lines.map((l) => l.length)));
  while (out[0].length < needCols) out = addCol(out);
  lines.forEach((cells, i) => cells.forEach((cell, j) => {
    if (out[r + i] && out[r + i][c + j] !== undefined) out[r + i][c + j] = cell;
  }));
  return out;
}

// ---------- 이미지 ----------
// 이미지 블록: { type: 'image', text: 설명 글, image: { id, w, h } }
// 그림 파일은 드라이브 "웹오피스/이미지" 폴더에 따로 있고, 페이지에는 이미지 id만 적는다.
export function isImageId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id);
}

export function cleanImage(img) {
  if (!img || typeof img !== 'object' || !isImageId(img.id)) return null;
  const n = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? Math.round(v) : 0);
  return { id: img.id, w: n(img.w), h: n(img.h) };
}

export function imageIdsOf(pages) {
  const ids = new Set();
  for (const p of pages) {
    if (p.deleted) continue;
    for (const b of p.blocks || []) if (b.type === 'image' && b.image && isImageId(b.image.id)) ids.add(b.image.id);
  }
  return ids;
}

export function isTableEmpty(b) {
  return !b.rows || b.rows.every((row) => row.every((c) => !cellText(c).trim()));
}

export function createPage({ title = '', parentId = null, order = Date.now(), now = Date.now() } = {}) {
  return {
    id: newId(),
    title,
    parentId,
    order,
    blocks: [createBlock('paragraph')],
    createdAt: now,
    updatedAt: now,
  };
}

// 줄 맨 앞에 입력한 마크다운식 단축 입력을 알아본다.
// 예: "# " -> 제목 1, "- " -> 글머리 목록, "[] " -> 체크박스
export function detectShortcut(text) {
  const rules = [
    [/^###\s/, 'h3'],
    [/^##\s/, 'h2'],
    [/^#\s/, 'h1'],
    [/^[-*]\s/, 'bullet'],
    [/^\d+[.)]\s/, 'numbered'],
    [/^\[\s?\]\s/, 'todo'],
    [/^\[[xX]\]\s/, 'todo', true],
    [/^>\s/, 'quote'],
    [/^```/, 'code'],
  ];
  if (text === '---') return { type: 'divider', rest: '' };
  for (const [re, type, checked] of rules) {
    const m = text.match(re);
    if (m) {
      const out = { type, rest: text.slice(m[0].length) };
      if (type === 'todo') out.checked = !!checked;
      return out;
    }
  }
  return null;
}

// 블록 글이 "/"로 시작하면 "/" 뒤 글자를 돌려준다. 아니면 null.
export function slashQuery(text) {
  if (!text.startsWith('/')) return null;
  const q = text.slice(1);
  if (q.includes('\n') || q.length > 20) return null;
  return q;
}

export function filterBlockTypes(query = '') {
  const q = query.trim().toLowerCase();
  return Object.entries(BLOCK_TYPES)
    .filter(([key, info]) => {
      if (!q) return true;
      return (
        key.includes(q) ||
        info.label.toLowerCase().includes(q) ||
        info.words.some((w) => w.toLowerCase().includes(q))
      );
    })
    .map(([key, info]) => ({ type: key, label: info.label }));
}

// Enter로 새 블록을 만들 때 새 블록의 종류
export function typeAfterEnter(type) {
  return LIST_TYPES.has(type) || type === 'quote' ? type : 'paragraph';
}

export function splitText(text, offset) {
  const o = Math.max(0, Math.min(offset, text.length));
  return [text.slice(0, o), text.slice(o)];
}

// 번호 목록의 번호: 바로 위로 이어진 번호 블록 수 + 1
export function numberFor(blocks, index) {
  let n = 1;
  for (let i = index - 1; i >= 0 && blocks[i].type === 'numbered'; i--) n++;
  return n;
}

export function pageText(page) {
  return (page.blocks || [])
    .map((b) => (b.type === 'table' && b.rows ? b.rows.map((r) => r.map(cellText).join(' ')).join('\n') : b.text || ''))
    .join('\n');
}

// 제목과 본문에서 찾기. 결과마다 앞뒤 글 조금(snippet)을 붙인다.
export function searchPages(pages, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const p of pages) {
    if (p.deleted) continue;
    const title = (p.title || '').toLowerCase();
    const body = pageText(p);
    const at = body.toLowerCase().indexOf(q);
    if (title.includes(q) || at >= 0) {
      let snippet = '';
      if (at >= 0) {
        const s = Math.max(0, at - 20);
        snippet = (s > 0 ? '…' : '') + body.slice(s, at + q.length + 30).replace(/\n/g, ' ');
      }
      out.push({ id: p.id, title: p.title || '제목 없음', snippet, inTitle: title.includes(q) });
    }
  }
  out.sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
  return out;
}

// 페이지 목록을 부모, 자식 나무 구조로 만든다.
export function buildTree(pages) {
  const live = pages.filter((p) => !p.deleted);
  const ids = new Set(live.map((p) => p.id));
  const byParent = new Map();
  for (const p of live) {
    const parent = p.parentId && ids.has(p.parentId) ? p.parentId : null;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(p);
  }
  const make = (parent, seen) =>
    (byParent.get(parent) || [])
      .slice()
      .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
      .filter((p) => !seen.has(p.id))
      .map((p) => {
        const next = new Set(seen).add(p.id);
        return { page: p, children: make(p.id, next) };
      });
  return make(null, new Set());
}

export function descendantIds(pages, id) {
  const out = [];
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const p of pages) {
      if (p.parentId === cur && !out.includes(p.id) && p.id !== id) {
        out.push(p.id);
        stack.push(p.id);
      }
    }
  }
  return out;
}

// 드라이브에서 받은 내용이 이상해도 앱이 깨지지 않게 다듬는다.
export function sanitizePage(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('페이지 형식이 아니에요');
  if (typeof raw.id !== 'string' || !raw.id) throw new Error('페이지 id가 없어요');
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const now = Date.now();
  const blocks = Array.isArray(raw.blocks) ? raw.blocks : [];
  const clean = blocks
    .filter((b) => b && typeof b === 'object')
    .map((b) => {
      const type = BLOCK_TYPES[b.type] ? b.type : 'paragraph';
      const out = { id: typeof b.id === 'string' && b.id ? b.id : newId(), type, text: typeof b.text === 'string' ? b.text : '' };
      if (type === 'todo') out.checked = !!b.checked;
      const runs = type === 'table' || type === 'code' || type === 'divider' || type === 'image' ? null : sanitizeRuns(b.runs, out.text);
      if (type === 'image') {
        const img = cleanImage(b.image);
        if (!img) return { id: out.id, type: 'paragraph', text: out.text };
        out.image = img;
      }
      if (runs) out.runs = runs;
      if (type === 'table') {
        out.text = '';
        out.rows = cleanRows(b.rows);
        out.header = b.header !== false;
      }
      return out;
    });
  if (!clean.length) clean.push(createBlock('paragraph'));
  return {
    id: raw.id,
    title: typeof raw.title === 'string' ? raw.title : '',
    parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
    order: num(raw.order, now),
    blocks: clean,
    createdAt: num(raw.createdAt, now),
    updatedAt: num(raw.updatedAt, now),
  };
}

// 드라이브에 올릴 내용 (기기 안 동기화 정보는 빼고)
export function pageForUpload(page) {
  const { id, title, parentId, order, blocks, createdAt, updatedAt } = page;
  return { app: 'web-office', version: 1, id, title, parentId, order, blocks, createdAt, updatedAt };
}
