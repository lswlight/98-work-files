// 노션 내보내기(Markdown & CSV, 하위 페이지 포함) zip을 웹오피스 페이지로 바꾼다
import { createPage, createBlock, makeCell, cleanRows, TABLE_MAX_ROWS } from './blocks.js';
import { normalize, setRuns, safeHref } from './marks.js';

const td = new TextDecoder('utf-8');
const ID_TAIL = /\s+[0-9a-f]{32}$/i;

// "회의록 1a2b...(32자).md" → "회의록"
export function titleFromName(name) {
  const base = name.split('/').pop().replace(/\.(md|csv)$/i, '').replace(/_all$/i, '');
  return base.replace(ID_TAIL, '').trim() || '제목 없음';
}

function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function joinPath(dir, rel) {
  const parts = (dir ? dir.split('/') : []).concat(rel.split('/'));
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function decodePath(s) {
  try {
    return decodeURIComponent(s);
  } catch (_) {
    return s;
  }
}

// ---------- 글 안 꾸밈 (**굵게**, *기울임*, ~~취소선~~, [링크](주소)) ----------
export function parseInline(src, marks = {}) {
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ ...marks, t: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);
    if (ch === '\\' && i + 1 < src.length && /[\\`*_~[\]()#+\-.!|>]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        buf += src.slice(i + 1, end);
        i = end + 1;
        continue;
      }
    }
    let m;
    if ((m = rest.match(/^(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/))) {
      flush();
      out.push(...parseInline(m[2], { ...marks, b: true, i: true }));
      i += m[0].length;
      continue;
    }
    if ((m = rest.match(/^(\*\*|__)(?=\S)([\s\S]*?\S)\1/))) {
      flush();
      out.push(...parseInline(m[2], { ...marks, b: true }));
      i += m[0].length;
      continue;
    }
    if ((m = rest.match(/^~~(?=\S)([\s\S]*?\S)~~/))) {
      flush();
      out.push(...parseInline(m[1], { ...marks, s: true }));
      i += m[0].length;
      continue;
    }
    if (ch === '*' && (m = rest.match(/^\*(?=[^\s*])([^*]*?[^\s*])\*/))) {
      flush();
      out.push(...parseInline(m[1], { ...marks, i: true }));
      i += m[0].length;
      continue;
    }
    if (ch === '_' && !/\w/.test(src[i - 1] || '') && (m = rest.match(/^_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/))) {
      flush();
      out.push(...parseInline(m[1], { ...marks, i: true }));
      i += m[0].length;
      continue;
    }
    if (ch === '!' && (m = rest.match(/^!\[([^\]]*)\]\(([^)]*)\)/))) {
      buf += m[1] ? `[이미지: ${m[1]}]` : '[이미지]';
      i += m[0].length;
      continue;
    }
    if (ch === '[' && (m = rest.match(/^\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/))) {
      flush();
      const href = /^https?:/i.test(m[2]) || /^mailto:/i.test(m[2]) ? safeHref(m[2]) : null; // 노션 안 링크는 글만 남긴다
      out.push(...parseInline(m[1] || m[2], href ? { ...marks, href } : marks));
      i += m[0].length;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return normalize(out);
}

function textBlock(type, src) {
  const b = createBlock(type);
  setRuns(b, parseInline(src));
  return b;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

// ---------- Markdown → 블록 ----------
// images: [{ block, path }] 로 사진 자리를 알려 준다 (사진 파일은 부른 쪽에서 넣는다)
export function markdownToBlocks(md, { dir = '', images = [] } = {}) {
  const lines = md.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let title = null;
  let para = null;
  let quote = null;
  let aside = false; // 노션 콜아웃(<aside>) 안인지
  const endPara = () => {
    if (para !== null) blocks.push(textBlock('paragraph', para));
    para = null;
  };
  const endQuote = () => {
    if (quote !== null && quote.trim()) blocks.push(textBlock('quote', quote));
    quote = null;
    aside = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      endPara();
      endQuote();
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) code.push(lines[i++]);
      const b = createBlock('code');
      b.text = code.join('\n');
      blocks.push(b);
      continue;
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      endPara();
      endQuote();
      const rows = [splitRow(line)];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(splitRow(lines[i++]));
      i--;
      const b = createBlock('table');
      b.rows = cleanRows(rows.slice(0, TABLE_MAX_ROWS).map((r) => r.map((c) => makeCell(parseInline(c.replace(/<br\s*\/?>/gi, '\n'))))));
      b.header = true;
      blocks.push(b);
      continue;
    }
    if (/^<aside>/i.test(trimmed)) {
      endPara();
      endQuote();
      aside = true;
      quote = trimmed.replace(/^<aside>/i, '').replace(/<\/aside>$/i, '').trim();
      if (/<\/aside>$/i.test(trimmed)) endQuote();
      continue;
    }
    if (aside) {
      if (/<\/aside>$/i.test(trimmed)) {
        const last = trimmed.replace(/<\/aside>$/i, '').trim();
        if (last) quote += (quote ? '\n' : '') + last;
        endQuote();
      } else if (trimmed) {
        quote += (quote ? '\n' : '') + trimmed;
      }
      continue;
    }
    if (!trimmed) {
      endPara();
      endQuote();
      continue;
    }
    let m;
    if ((m = trimmed.match(/^(#{1,6})\s+(.*)$/))) {
      endPara();
      endQuote();
      if (title === null && m[1].length === 1 && !blocks.length) {
        title = parseInline(m[2]).map((r) => r.t).join('');
        continue;
      }
      blocks.push(textBlock(m[1].length === 1 ? 'h1' : m[1].length === 2 ? 'h2' : 'h3', m[2]));
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      endPara();
      endQuote();
      blocks.push(createBlock('divider'));
      continue;
    }
    if ((m = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/))) {
      endPara();
      endQuote();
      const ref = m[2].replace(/\s+"[^"]*"$/, '');
      const b = createBlock('paragraph');
      const alt = m[1] && !/\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i.test(m[1]) ? m[1] : '';
      if (/^https?:/i.test(ref)) {
        setRuns(b, [{ t: alt || '바깥 이미지', href: safeHref(ref) || undefined }]);
      } else {
        b.text = alt;
        images.push({ block: b, path: joinPath(dir, decodePath(ref)) });
      }
      blocks.push(b);
      continue;
    }
    if ((m = trimmed.match(/^>\s?(.*)$/))) {
      endPara();
      quote = quote === null ? m[1] : quote + '\n' + m[1];
      continue;
    }
    endQuote();
    if ((m = trimmed.match(/^[-*+]\s+\[( |x|X)\]\s+(.*)$/))) {
      endPara();
      const b = textBlock('todo', m[2]);
      b.checked = m[1] !== ' ';
      blocks.push(b);
      continue;
    }
    if ((m = trimmed.match(/^[-*+]\s+(.*)$/))) {
      endPara();
      blocks.push(textBlock('bullet', m[1]));
      continue;
    }
    if ((m = trimmed.match(/^\d+[.)]\s+(.*)$/))) {
      endPara();
      blocks.push(textBlock('numbered', m[1]));
      continue;
    }
    para = para === null ? trimmed : para + '\n' + trimmed;
  }
  endPara();
  endQuote();
  return { title, blocks };
}

// ---------- CSV (노션 데이터베이스) → 표 ----------
export function parseCsv(text) {
  const s = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ''));
}

// ---------- 전체 가져오기 ----------
// entries: zip 안 파일 목록 ({ name, read() })
// saveImage(path, bytes) → Promise<{ id, w, h } | null>: 사진을 기기에 넣고 이미지 id를 돌려준다
// 돌려주는 값: { pages, root, stats }
export async function importNotion(entries, { saveImage = async () => null, now = Date.now(), onProgress = () => {} } = {}) {
  const files = entries.filter((e) => !/(^|\/)(__MACOSX|\.DS_Store)/.test(e.name));
  const byName = new Map(files.map((e) => [e.name, e]));
  const stats = { pages: 0, tables: 0, images: 0, missingImages: 0 };
  const stamp = new Date(now);
  const p2 = (n) => String(n).padStart(2, '0');
  const root = createPage({ title: `노션에서 가져옴 ${stamp.getFullYear()}-${p2(stamp.getMonth() + 1)}-${p2(stamp.getDate())}`, order: now, now });
  const pages = [root];
  const folderPage = new Map(); // "폴더 경로" → 그 폴더의 주인 페이지 (하위 페이지의 부모)

  // 같은 데이터베이스는 _all.csv가 있으면 그것만
  const csvs = files.filter((e) => /\.csv$/i.test(e.name));
  const allSet = new Set(csvs.filter((e) => /_all\.csv$/i.test(e.name)).map((e) => e.name.replace(/_all\.csv$/i, '.csv')));
  const docs = files
    .filter((e) => /\.md$/i.test(e.name) || (/\.csv$/i.test(e.name) && !allSet.has(e.name)))
    .sort((a, b) => a.name.split('/').length - b.name.split('/').length || a.name.localeCompare(b.name, 'ko'));

  let done = 0;
  const pending = [];
  for (const e of docs) {
    const text = td.decode(await e.read());
    const page = createPage({ title: titleFromName(e.name), order: done + 1, now });
    const dir = dirOf(e.name);
    if (/\.csv$/i.test(e.name)) {
      const rows = parseCsv(text);
      if (rows.length) {
        const t = createBlock('table');
        t.rows = cleanRows(rows.slice(0, TABLE_MAX_ROWS));
        t.header = true;
        page.blocks = [t];
        if (rows.length > TABLE_MAX_ROWS) page.blocks.push(createBlock('paragraph', `줄이 많아서 앞 ${TABLE_MAX_ROWS}줄만 가져왔어요.`));
        stats.tables++;
      }
    } else {
      const imgs = [];
      const { title, blocks } = markdownToBlocks(text, { dir, images: imgs });
      if (title) page.title = title;
      if (blocks.length) page.blocks = blocks;
      stats.tables += blocks.filter((b) => b.type === 'table').length;
      pending.push(...imgs);
    }
    folderPage.set(e.name.replace(/(_all)?\.(md|csv)$/i, ''), page);
    page._dir = dir;
    pages.push(page);
    stats.pages++;
    done++;
    onProgress({ done, total: docs.length, stage: 'pages' });
  }
  // 부모 잇기: "A 1234/B 5678.md"의 부모는 "A 1234.md"
  for (const p of pages) {
    if (p === root) continue;
    let d = p._dir;
    let parent = null;
    while (d && !parent) {
      parent = folderPage.get(d) || null;
      if (parent === p) parent = null;
      d = dirOf(d);
    }
    p.parentId = (parent || root).id;
    delete p._dir;
  }
  // 사진 넣기
  let n = 0;
  for (const { block, path } of pending) {
    n++;
    onProgress({ done: n, total: pending.length, stage: 'images' });
    let entry = byName.get(path);
    if (!entry) {
      const base = path.split('/').pop();
      entry = files.find((f) => f.name.endsWith('/' + base) || f.name === base);
    }
    let got = null;
    if (entry) {
      try {
        got = await saveImage(entry.name, await entry.read());
      } catch (_) {
        got = null;
      }
    }
    if (got) {
      block.type = 'image';
      block.image = { id: got.id, w: got.w || 0, h: got.h || 0 };
      delete block.runs;
      stats.images++;
    } else {
      setRuns(block, [{ t: `[가져오지 못한 사진: ${path.split('/').pop()}]` }]);
      stats.missingImages++;
    }
  }
  return { pages, root, stats };
}
