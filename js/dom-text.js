// contenteditable 칸에서 글자와 커서 위치를 읽고 쓰는 도우미
import { COLORS, SIZES, safeHref } from './marks.js';

function walk(node, out) {
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out.push(child.data);
    } else if (child.nodeName === 'BR') {
      out.push('\n');
    } else if (child.nodeType === 1 || child.nodeType === 11) {
      const block = child.nodeName === 'DIV' || child.nodeName === 'P';
      if (block && out.length && !out[out.length - 1].endsWith('\n')) out.push('\n');
      walk(child, out);
    }
  }
}

export function readText(el) {
  const out = [];
  walk(el, out);
  let text = out.join('');
  // 브라우저가 빈 칸이나 끝에 몰래 넣는 줄바꿈(<br>) 하나는 빼고 읽는다
  if (el.lastChild && el.lastChild.nodeName === 'BR' && text.endsWith('\n')) text = text.slice(0, -1);
  return text;
}

export function writeText(el, text) {
  el.textContent = text;
}

export function caretOffset(el) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.endContainer)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.endContainer, r.endOffset);
  const out = [];
  walk(pre.cloneContents(), out);
  return out.join('').length;
}

export function selectionCollapsed() {
  const sel = window.getSelection();
  return !sel || !sel.rangeCount || sel.getRangeAt(0).collapsed;
}

export function setCaret(el, offset) {
  el.focus({ preventScroll: false });
  const sel = window.getSelection();
  const range = document.createRange();
  let remaining = Math.max(0, offset);
  const nodes = [];
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) nodes.push(tw.currentNode);
  let placed = false;
  for (const n of nodes) {
    if (remaining <= n.data.length) {
      range.setStart(n, remaining);
      placed = true;
      break;
    }
    remaining -= n.data.length;
  }
  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  } else {
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export function insertTextAtCaret(text) {
  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch (_) {
    ok = false;
  }
  if (ok) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  r.deleteContents();
  const t = document.createTextNode(text);
  r.insertNode(t);
  r.setStartAfter(t);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

export function makeEditable(el) {
  el.setAttribute('contenteditable', 'plaintext-only');
  if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
  el.setAttribute('spellcheck', 'false');
}

// ---------- 서식 있는 글 ----------

const TAG_MARKS = { B: { b: true }, STRONG: { b: true }, I: { i: true }, EM: { i: true }, U: { u: true }, S: { s: true }, STRIKE: { s: true }, DEL: { s: true } };

function marksOf(elNode, inherited) {
  const m = { ...inherited };
  Object.assign(m, TAG_MARKS[elNode.nodeName] || {});
  const d = elNode.dataset || {};
  if (d.b) m.b = true;
  if (d.i) m.i = true;
  if (d.u) m.u = true;
  if (d.s) m.s = true;
  if (d.size && SIZES[d.size]) m.size = d.size;
  if (d.color && COLORS[d.color]) m.color = d.color;
  if (d.bg && COLORS[d.bg]) m.bg = d.bg;
  if (d.href) m.href = d.href;
  if (elNode.nodeName === 'A' && elNode.getAttribute('href')) m.href = elNode.getAttribute('href');
  return m;
}

function walkRuns(node, inherited, out, state) {
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out.push({ ...inherited, t: child.data });
      state.lastBr = false;
    } else if (child.nodeName === 'BR') {
      out.push({ ...inherited, t: '\n' });
      state.lastBr = true;
    } else if (child.nodeType === 1) {
      const block = child.nodeName === 'DIV' || child.nodeName === 'P';
      if (block && out.length && !out[out.length - 1].t.endsWith('\n')) out.push({ t: '\n' });
      walkRuns(child, marksOf(child, inherited), out, state);
    }
  }
}

// 칸 안의 글을 서식 조각 목록으로 읽는다 (정리는 marks.normalize가 한다)
export function readRuns(el) {
  const out = [];
  walkRuns(el, {}, out, { lastBr: false });
  if (el.lastChild && el.lastChild.nodeName === 'BR' && out.length && out[out.length - 1].t === '\n') out.pop();
  return out.map((r) => (r.href ? { ...r, href: safeHref(r.href) || undefined } : r));
}

// 서식 조각을 화면에 그린다. 글은 늘 textContent로 넣어서 HTML로 해석되지 않게 한다.
export function renderRuns(el, runs) {
  el.textContent = '';
  for (const r of runs) {
    const marked = r.b || r.i || r.u || r.s || r.size || r.color || r.bg || r.href;
    if (!marked) {
      el.appendChild(document.createTextNode(r.t));
      continue;
    }
    const span = document.createElement('span');
    span.className = 'mk';
    for (const k of ['b', 'i', 'u', 's']) if (r[k]) span.dataset[k] = '1';
    if (r.size) span.dataset.size = r.size;
    if (r.color) span.dataset.color = r.color;
    if (r.bg) span.dataset.bg = r.bg;
    if (r.href) {
      span.dataset.href = r.href;
      span.title = r.href + ' (Ctrl 또는 ⌘를 누른 채 누르면 열려요)';
    }
    span.textContent = r.t;
    el.appendChild(span);
  }
  ensureTrailingBr(el);
}

// 글이 줄바꿈으로 끝나면 브라우저가 빈 줄을 보여 주도록 끝에 <br> 하나를 둔다 (읽을 때는 빠짐)
export function ensureTrailingBr(el) {
  const text = el.textContent;
  if (text.endsWith('\n') && !(el.lastChild && el.lastChild.nodeName === 'BR')) el.appendChild(document.createElement('br'));
}

// 선택한 범위의 처음과 끝 (글자 위치)
export function selectionOffsets(el) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
  const count = (container, offset) => {
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(container, offset);
    const out = [];
    walk(pre.cloneContents(), out);
    return out.join('').length;
  };
  return { start: count(r.startContainer, r.startOffset), end: count(r.endContainer, r.endOffset) };
}

function pointAt(el, offset) {
  let remaining = Math.max(0, offset);
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last = null;
  while (tw.nextNode()) {
    const n = tw.currentNode;
    last = n;
    if (remaining <= n.data.length) return [n, remaining];
    remaining -= n.data.length;
  }
  return last ? [last, last.data.length] : [el, el.childNodes.length];
}

export function setSelection(el, start, end) {
  el.focus({ preventScroll: true });
  const sel = window.getSelection();
  const range = document.createRange();
  const [sn, so] = pointAt(el, start);
  const [en, eo] = pointAt(el, end);
  range.setStart(sn, so);
  range.setEnd(en, eo);
  sel.removeAllRanges();
  sel.addRange(range);
}

// 커서 자리에 글자를 손으로 넣는다 (줄바꿈처럼 브라우저 기본 동작이 엉뚱할 때)
export function insertPlainAtCaret(text) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  r.deleteContents();
  const t = document.createTextNode(text);
  r.insertNode(t);
  r.setStartAfter(t);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

export function makeRichEditable(el) {
  el.setAttribute('contenteditable', 'true');
  el.setAttribute('spellcheck', 'false');
}
