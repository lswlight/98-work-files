// contenteditable 칸에서 글자와 커서 위치를 읽고 쓰는 도우미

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
