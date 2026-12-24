// 글자 서식(굵게, 색 등)을 "조각(run)" 목록으로 다루는 순수 함수 모음
// 조각 하나 = { t: '글자', b, i, u, s, size, color, bg, href }
// 블록에는 text(서식 없는 글 전체)를 늘 같이 두어서, 예전 버전 앱이나 검색은 text만 보면 된다.

export const MARK_KEYS = ['b', 'i', 'u', 's', 'size', 'color', 'bg', 'href'];
export const SIZES = { s: { label: '작게', em: 0.85 }, l: { label: '크게', em: 1.25 }, xl: { label: '아주 크게', em: 1.6 } };
export const COLORS = {
  gray: { label: '회색', fg: '#787774', bg: '#f1f1ef' },
  brown: { label: '갈색', fg: '#9f6b53', bg: '#f4eeee' },
  orange: { label: '주황', fg: '#d9730d', bg: '#fbecdd' },
  yellow: { label: '노랑', fg: '#cb912f', bg: '#fbf3db' },
  green: { label: '초록', fg: '#448361', bg: '#edf3ec' },
  blue: { label: '파랑', fg: '#337ea9', bg: '#e7f3f8' },
  purple: { label: '보라', fg: '#9065b0', bg: '#f6f3f9' },
  pink: { label: '분홍', fg: '#c14c8a', bg: '#faf1f5' },
  red: { label: '빨강', fg: '#d44c47', bg: '#fdebec' },
};

function same(a, b) {
  return MARK_KEYS.every((k) => (a[k] || null) === (b[k] || null));
}

function clean(run) {
  const out = { t: String(run.t || '') };
  for (const k of ['b', 'i', 'u', 's']) if (run[k]) out[k] = true;
  if (run.size && SIZES[run.size]) out.size = run.size;
  if (run.color && COLORS[run.color]) out.color = run.color;
  if (run.bg && COLORS[run.bg]) out.bg = run.bg;
  const href = safeHref(run.href);
  if (href) out.href = href;
  return out;
}

export function hasMarks(run) {
  return MARK_KEYS.some((k) => run[k]);
}

// 붙어 있는 같은 서식 조각은 합치고, 빈 조각은 없앤다
export function normalize(runs) {
  const out = [];
  for (const r of runs || []) {
    const c = clean(r);
    if (!c.t) continue;
    const last = out[out.length - 1];
    if (last && same(last, c)) last.t += c.t;
    else out.push(c);
  }
  return out;
}

export function runsText(runs) {
  return (runs || []).map((r) => r.t).join('');
}

export function getRuns(block) {
  if (Array.isArray(block.runs) && block.runs.length) return normalize(block.runs);
  return block.text ? [{ t: block.text }] : [];
}

// 블록에 조각을 넣는다. 서식이 하나도 없으면 runs를 빼서 예전 모양 그대로 둔다.
export function setRuns(block, runs) {
  const n = normalize(runs);
  block.text = runsText(n);
  if (n.some(hasMarks)) block.runs = n;
  else delete block.runs;
  return block;
}

export function splitRuns(runs, offset) {
  const left = [];
  const right = [];
  let pos = 0;
  for (const r of runs) {
    const end = pos + r.t.length;
    if (end <= offset) left.push({ ...r });
    else if (pos >= offset) right.push({ ...r });
    else {
      left.push({ ...r, t: r.t.slice(0, offset - pos) });
      right.push({ ...r, t: r.t.slice(offset - pos) });
    }
    pos = end;
  }
  return [normalize(left), normalize(right)];
}

export function sliceRuns(runs, start, end) {
  return splitRuns(splitRuns(runs, start)[1], end - start)[0];
}

// [start, end) 범위에 서식 하나를 켜거나(value) 끈다(null)
export function applyMark(runs, start, end, key, value) {
  if (!MARK_KEYS.includes(key) || end <= start) return normalize(runs);
  const [a, rest] = splitRuns(runs, start);
  const [mid, c] = splitRuns(rest, end - start);
  const changed = mid.map((r) => {
    const n = { ...r };
    if (value === null || value === undefined || value === false) delete n[key];
    else n[key] = value;
    return n;
  });
  return normalize([...a, ...changed, ...c]);
}

export function clearMarks(runs, start, end) {
  let out = runs;
  for (const k of MARK_KEYS) out = applyMark(out, start, end, k, null);
  return out;
}

// 범위 안 글자가 모두 그 서식인지 (굵게 단추를 켤지 끌지 정할 때)
export function allHave(runs, start, end, key, value = true) {
  const mid = sliceRuns(runs, start, end);
  if (!mid.length) return false;
  return mid.every((r) => (value === true ? !!r[key] : r[key] === value));
}

export function marksAt(runs, offset) {
  let pos = 0;
  for (const r of runs) {
    if (offset >= pos && offset < pos + r.t.length) return r;
    pos += r.t.length;
  }
  return runs.length ? runs[runs.length - 1] : {};
}

export function safeHref(raw) {
  if (typeof raw !== 'string') return null;
  let u = raw.trim();
  if (!u) return null;
  if (/^mailto:[^\s]+@[^\s]+$/i.test(u)) return u;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) {
    if (/^[^\s/]+\.[^\s]{2,}/.test(u)) u = 'https://' + u;
    else return null;
  }
  try {
    const p = new URL(u);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return null;
    return p.href;
  } catch (_) {
    return null;
  }
}

export function sanitizeRuns(raw, text) {
  if (!Array.isArray(raw)) return null;
  const n = normalize(raw.filter((r) => r && typeof r === 'object' && typeof r.t === 'string'));
  if (!n.length || runsText(n) !== text) return null; // 글과 안 맞으면 서식은 버리고 글만 쓴다
  return n.some(hasMarks) ? n : null;
}

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 구글 문서 사본용 HTML (색은 밝은 화면 기준 고정값)
export function runsToHtml(runs) {
  return normalize(runs)
    .map((r) => {
      let h = esc(r.t).replace(/\n/g, '<br>');
      const style = [];
      if (r.size) style.push(`font-size:${SIZES[r.size].em}em`);
      if (r.color) style.push(`color:${COLORS[r.color].fg}`);
      if (r.bg) style.push(`background-color:${COLORS[r.bg].bg}`);
      if (r.b) h = `<b>${h}</b>`;
      if (r.i) h = `<i>${h}</i>`;
      if (r.u) h = `<u>${h}</u>`;
      if (r.s) h = `<s>${h}</s>`;
      if (style.length) h = `<span style="${style.join(';')}">${h}</span>`;
      if (r.href) h = `<a href="${esc(r.href)}">${h}</a>`;
      return h;
    })
    .join('');
}
