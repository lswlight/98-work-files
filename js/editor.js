// 노션식 블록 편집 화면
import {
  BLOCK_TYPES, createBlock, detectShortcut, slashQuery, filterBlockTypes,
  typeAfterEnter, splitText, numberFor, LIST_TYPES,
} from './blocks.js';
import { readText, writeText, caretOffset, selectionCollapsed, setCaret, insertTextAtCaret, makeEditable } from './dom-text.js';

const PLACEHOLDER = {
  paragraph: '"/"를 누르면 블록 종류를 고를 수 있어요',
  h1: '제목 1', h2: '제목 2', h3: '제목 3',
  bullet: '목록', numbered: '목록', todo: '할 일', quote: '인용', code: '코드',
};

export class Editor {
  constructor(root, { onChange } = {}) {
    this.root = root;
    this.onChange = onChange || (() => {});
    this.page = null;
    this.menu = null; // { blockId, items, index, el }
    this.shiftEnter = false;

    this.titleEl = document.createElement('div');
    this.titleEl.className = 'page-title';
    this.titleEl.dataset.placeholder = '제목 없음';
    makeEditable(this.titleEl);
    this.blocksEl = document.createElement('div');
    this.blocksEl.className = 'blocks';
    this.tailEl = document.createElement('div');
    this.tailEl.className = 'blocks-tail';
    root.append(this.titleEl, this.blocksEl, this.tailEl);

    this.titleEl.addEventListener('input', () => {
      this.page.title = readText(this.titleEl).replace(/\n/g, ' ').trim();
      this.emit(true);
    });
    this.titleEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.focusBlock(0, 0);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.focusBlock(0, 0);
      }
    });
    this.titleEl.addEventListener('paste', (e) => {
      e.preventDefault();
      insertTextAtCaret((e.clipboardData.getData('text/plain') || '').replace(/\s*\n\s*/g, ' '));
    });
    this.tailEl.addEventListener('click', () => this.focusEnd());
  }

  load(page) {
    this.closeMenu();
    this.page = page;
    writeText(this.titleEl, page.title || '');
    this.render();
  }

  emit(titleChanged = false) {
    this.onChange(this.page, { titleChanged });
  }

  index(id) {
    return this.page.blocks.findIndex((b) => b.id === id);
  }

  textEl(id) {
    return this.blocksEl.querySelector(`[data-id="${CSS.escape(id)}"] .text`);
  }

  render(focus) {
    this.blocksEl.textContent = '';
    this.page.blocks.forEach((b, i) => this.blocksEl.appendChild(this.renderBlock(b, i)));
    if (focus) this.focusBlockId(focus.id, focus.offset);
  }

  renderBlock(b, i) {
    const row = document.createElement('div');
    row.className = 'block type-' + b.type;
    row.dataset.id = b.id;

    if (b.type === 'divider') {
      row.tabIndex = 0;
      row.appendChild(document.createElement('hr'));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          this.removeBlock(b.id, -1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          this.insertAfter(b.id, createBlock('paragraph'));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          this.focusBlock(this.index(b.id) - 1, Infinity);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          this.focusBlock(this.index(b.id) + 1, 0);
        }
      });
      return row;
    }

    if (b.type === 'bullet') {
      const m = document.createElement('span');
      m.className = 'marker';
      m.textContent = '•';
      row.appendChild(m);
    } else if (b.type === 'numbered') {
      const m = document.createElement('span');
      m.className = 'marker num';
      m.textContent = numberFor(this.page.blocks, i) + '.';
      row.appendChild(m);
    } else if (b.type === 'todo') {
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.className = 'check';
      c.checked = !!b.checked;
      c.setAttribute('aria-label', '완료');
      if (b.checked) row.classList.add('done');
      c.addEventListener('change', () => {
        b.checked = c.checked;
        row.classList.toggle('done', c.checked);
        this.emit();
      });
      row.appendChild(c);
    }

    const t = document.createElement('div');
    t.className = 'text';
    t.dataset.placeholder = PLACEHOLDER[b.type] || '';
    makeEditable(t);
    writeText(t, b.text);
    row.appendChild(t);

    t.addEventListener('input', () => this.onInput(b, t));
    t.addEventListener('keydown', (e) => this.onKeyDown(e, b, t));
    t.addEventListener('beforeinput', (e) => this.onBeforeInput(e, b, t));
    t.addEventListener('paste', (e) => this.onPaste(e, b, t));
    t.addEventListener('blur', () => setTimeout(() => {
      if (this.menu && this.menu.blockId === b.id && document.activeElement !== t) this.closeMenu();
    }, 150));
    return row;
  }

  // ---------- 입력 ----------
  onInput(b, t) {
    b.text = readText(t);
    if (b.type === 'paragraph') {
      const sc = detectShortcut(b.text);
      if (sc) {
        this.convert(b, sc.type, sc.rest, sc.checked);
        return;
      }
    }
    const q = b.type !== 'code' ? slashQuery(b.text) : null;
    if (q !== null) this.openMenu(b, q);
    else this.closeMenu();
    this.emit();
  }

  onKeyDown(e, b, t) {
    if (this.menu && this.menu.blockId === b.id) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = this.menu.items.length;
        if (n) this.menu.index = (this.menu.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        this.drawMenu();
        return;
      }
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        const item = this.menu.items[this.menu.index];
        if (item) this.applyMenu(b, item.type);
        else this.closeMenu();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeMenu();
        return;
      }
    }
    if (e.isComposing) return;
    this.shiftEnter = e.key === 'Enter' && e.shiftKey;

    if (e.key === 'Enter') {
      if (b.type === 'code' && !(e.ctrlKey || e.metaKey)) return; // 코드 안에서는 줄바꿈
      if (e.shiftKey && b.type !== 'code') return; // Shift+Enter는 블록 안 줄바꿈
      e.preventDefault();
      if (b.type === 'code') this.insertAfter(b.id, createBlock('paragraph'));
      else this.splitBlock(b, t);
      return;
    }
    if (e.key === 'Backspace' && selectionCollapsed() && caretOffset(t) === 0) {
      e.preventDefault();
      this.backspaceAtStart(b);
      return;
    }
    if (e.key === 'ArrowUp' && caretOffset(t) === 0) {
      const i = this.index(b.id);
      e.preventDefault();
      if (i === 0) setCaret(this.titleEl, Infinity);
      else this.focusBlock(i - 1, Infinity);
      return;
    }
    if (e.key === 'ArrowDown' && caretOffset(t) === readText(t).length) {
      const i = this.index(b.id);
      if (i < this.page.blocks.length - 1) {
        e.preventDefault();
        this.focusBlock(i + 1, 0);
      }
    }
  }

  // 휴대폰 키보드는 keydown 대신 이 이벤트로 Enter, 지우기를 알려 줄 때가 많다
  onBeforeInput(e, b, t) {
    const enterLike = e.inputType === 'insertParagraph' || (e.inputType === 'insertLineBreak' && !this.shiftEnter);
    this.shiftEnter = false;
    if (enterLike && b.type !== 'code') {
      e.preventDefault();
      if (this.menu && this.menu.blockId === b.id && this.menu.items[this.menu.index]) {
        this.applyMenu(b, this.menu.items[this.menu.index].type);
      } else {
        this.splitBlock(b, t);
      }
      return;
    }
    if (e.inputType === 'deleteContentBackward' && selectionCollapsed() && caretOffset(t) === 0) {
      e.preventDefault();
      this.backspaceAtStart(b);
    }
  }

  onPaste(e, b, t) {
    e.preventDefault();
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!text) return;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (b.type === 'code' || lines.length === 1) {
      insertTextAtCaret(text.replace(/\r\n?/g, '\n'));
      b.text = readText(t);
      this.emit();
      return;
    }
    // 여러 줄은 줄마다 블록 하나로
    const off = caretOffset(t) ?? readText(t).length;
    const [before, after] = splitText(readText(t), off);
    b.text = before + lines[0];
    const i = this.index(b.id);
    const added = lines.slice(1).map((line) => {
      const sc = detectShortcut(line);
      const nb = createBlock(sc ? sc.type : 'paragraph', sc ? sc.rest : line);
      if (sc && sc.type === 'todo') nb.checked = !!sc.checked;
      return nb;
    });
    const last = added[added.length - 1];
    const caret = last.text.length;
    last.text += after;
    this.page.blocks.splice(i + 1, 0, ...added);
    this.render({ id: last.id, offset: caret });
    this.emit();
  }

  // ---------- 블록 바꾸기 ----------
  convert(b, type, text = b.text, checked) {
    b.type = type;
    b.text = type === 'divider' ? '' : text;
    if (type === 'todo') b.checked = !!checked;
    else delete b.checked;
    this.closeMenu();
    if (type === 'divider') {
      const i = this.index(b.id);
      const next = this.page.blocks[i + 1];
      if (next && next.type === 'paragraph' && !next.text) {
        this.render({ id: next.id, offset: 0 });
      } else {
        const nb = createBlock('paragraph');
        this.page.blocks.splice(i + 1, 0, nb);
        this.render({ id: nb.id, offset: 0 });
      }
    } else {
      this.render({ id: b.id, offset: b.text.length });
    }
    this.emit();
  }

  splitBlock(b, t) {
    const off = caretOffset(t) ?? readText(t).length;
    b.text = readText(t);
    if (LIST_TYPES.has(b.type) && b.text === '') {
      this.convert(b, 'paragraph', '');
      return;
    }
    const i = this.index(b.id);
    if (off === 0 && b.text !== '') {
      const nb = createBlock(LIST_TYPES.has(b.type) ? b.type : 'paragraph');
      this.page.blocks.splice(i, 0, nb);
      this.render({ id: b.id, offset: 0 });
    } else {
      const [a, rest] = splitText(b.text, off);
      b.text = a;
      const nb = createBlock(typeAfterEnter(b.type), rest);
      this.page.blocks.splice(i + 1, 0, nb);
      this.render({ id: nb.id, offset: 0 });
    }
    this.emit();
  }

  backspaceAtStart(b) {
    const i = this.index(b.id);
    if (b.type !== 'paragraph') {
      this.convert(b, 'paragraph', b.text);
      return;
    }
    if (i === 0) {
      if (!b.text && this.page.blocks.length > 1) this.removeBlock(b.id, 1);
      else setCaret(this.titleEl, Infinity);
      return;
    }
    const prev = this.page.blocks[i - 1];
    if (prev.type === 'divider') {
      this.page.blocks.splice(i - 1, 1);
      this.render({ id: b.id, offset: 0 });
      this.emit();
      return;
    }
    const at = prev.text.length;
    prev.text += b.text;
    this.page.blocks.splice(i, 1);
    this.render({ id: prev.id, offset: at });
    this.emit();
  }

  insertAfter(id, nb) {
    const i = this.index(id);
    this.page.blocks.splice(i + 1, 0, nb);
    this.render({ id: nb.id, offset: 0 });
    this.emit();
  }

  removeBlock(id, focusDir) {
    const i = this.index(id);
    if (i < 0) return;
    this.page.blocks.splice(i, 1);
    if (!this.page.blocks.length) this.page.blocks.push(createBlock('paragraph'));
    const j = Math.max(0, Math.min(this.page.blocks.length - 1, focusDir < 0 ? i - 1 : i));
    const target = this.page.blocks[j];
    this.render({ id: target.id, offset: focusDir < 0 ? Infinity : 0 });
    this.emit();
  }

  // ---------- 커서 ----------
  focusBlock(i, offset) {
    const b = this.page.blocks[i];
    if (b) this.focusBlockId(b.id, offset);
  }

  focusBlockId(id, offset) {
    const row = this.blocksEl.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!row) return;
    const t = row.querySelector('.text');
    if (!t) {
      row.focus();
      return;
    }
    setCaret(t, offset === Infinity ? readText(t).length : offset);
  }

  focusEnd() {
    const last = this.page.blocks[this.page.blocks.length - 1];
    if (last && last.type === 'paragraph' && !last.text) {
      this.focusBlockId(last.id, 0);
    } else {
      const nb = createBlock('paragraph');
      this.page.blocks.push(nb);
      this.render({ id: nb.id, offset: 0 });
      this.emit();
    }
  }

  // ---------- "/" 메뉴 ----------
  openMenu(b, query) {
    const items = filterBlockTypes(query);
    if (!this.menu || this.menu.blockId !== b.id) {
      this.closeMenu();
      const el = document.createElement('div');
      el.className = 'slash-menu';
      el.setAttribute('role', 'listbox');
      this.root.appendChild(el);
      this.menu = { blockId: b.id, items, index: 0, el };
    } else {
      this.menu.items = items;
      this.menu.index = Math.min(this.menu.index, Math.max(0, items.length - 1));
    }
    const row = this.blocksEl.querySelector(`[data-id="${CSS.escape(b.id)}"]`);
    if (row) {
      this.menu.el.style.top = row.offsetTop + row.offsetHeight + 4 + 'px';
      this.menu.el.style.left = row.offsetLeft + 24 + 'px';
    }
    this.drawMenu();
  }

  drawMenu() {
    const { el, items, index } = this.menu;
    el.textContent = '';
    if (!items.length) {
      const none = document.createElement('div');
      none.className = 'slash-empty';
      none.textContent = '맞는 블록이 없어요';
      el.appendChild(none);
      return;
    }
    items.forEach((it, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slash-item' + (i === index ? ' active' : '');
      btn.textContent = it.label;
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // 커서를 지키려고
      btn.addEventListener('click', () => {
        const b = this.page.blocks.find((x) => x.id === this.menu.blockId);
        if (b) this.applyMenu(b, it.type);
      });
      el.appendChild(btn);
    });
  }

  applyMenu(b, type) {
    this.convert(b, type, '');
  }

  closeMenu() {
    if (this.menu) {
      this.menu.el.remove();
      this.menu = null;
    }
  }
}

export { BLOCK_TYPES };
