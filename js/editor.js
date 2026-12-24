// 노션식 블록 편집 화면 (글자 서식, 표 포함)
import {
  BLOCK_TYPES, createBlock, detectShortcut, slashQuery, filterBlockTypes,
  typeAfterEnter, numberFor, LIST_TYPES, emptyRows, addRow, addCol, removeRow, removeCol, pasteGrid, isTableEmpty,
  cellText, cellRuns, makeCell,
} from './blocks.js';
import {
  getRuns, setRuns, splitRuns, applyMark, clearMarks, allHave, marksAt, safeHref, SIZES, COLORS,
} from './marks.js';
import {
  readText, writeText, caretOffset, selectionCollapsed, setCaret, insertTextAtCaret, makeEditable,
  readRuns, renderRuns, selectionOffsets, setSelection, insertPlainAtCaret, makeRichEditable, ensureTrailingBr,
} from './dom-text.js';

const PLACEHOLDER = {
  paragraph: '"/"를 누르면 블록 종류를 고를 수 있어요',
  h1: '제목 1', h2: '제목 2', h3: '제목 3',
  bullet: '목록', numbered: '목록', todo: '할 일', quote: '인용', code: '코드', image: '사진 설명 (안 써도 돼요)',
};
const PLAIN_TYPES = new Set(['code', 'image']); // 서식 없이 글만 쓰는 블록 (이미지는 설명 글)

const isRich = (b) => !PLAIN_TYPES.has(b.type) && b.type !== 'divider' && b.type !== 'table';

// 클립보드에 들어 있는 사진 파일
function pastedImage(e) {
  const items = (e.clipboardData && e.clipboardData.files) || [];
  for (const f of items) if (f && /^image\//.test(f.type)) return f;
  return null;
}

export class Editor {
  // images: { pick(file?) → Promise<{id,w,h}|null>, url(id) → Promise<string|null> }
  constructor(root, { onChange, images } = {}) {
    this.root = root;
    this.onChange = onChange || (() => {});
    this.images = images || { pick: async () => null, url: async () => null };
    this.page = null;
    this.menu = null; // "/" 메뉴 { blockId, items, index, el }
    this.shiftEnter = false;
    this.saved = null; // 서식 막대가 쓸 선택 범위 { id, start, end }
    this.cellFocus = null; // 마지막으로 누른 표 칸 { id, r, c }

    this.titleEl = document.createElement('div');
    this.titleEl.className = 'page-title';
    this.titleEl.dataset.placeholder = '제목 없음';
    makeEditable(this.titleEl);
    this.blocksEl = document.createElement('div');
    this.blocksEl.className = 'blocks';
    this.tailEl = document.createElement('div');
    this.tailEl.className = 'blocks-tail';
    root.append(this.titleEl, this.blocksEl, this.tailEl);
    this.buildToolbar();

    this.titleEl.addEventListener('input', () => {
      this.page.title = readText(this.titleEl).replace(/\n/g, ' ').trim();
      this.emit(true);
    });
    this.titleEl.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' && !e.isComposing) || e.key === 'ArrowDown') {
        e.preventDefault();
        this.focusBlock(0, 0);
      }
    });
    this.titleEl.addEventListener('paste', (e) => {
      e.preventDefault();
      insertTextAtCaret((e.clipboardData.getData('text/plain') || '').replace(/\s*\n\s*/g, ' '));
    });
    this.tailEl.addEventListener('click', () => this.focusEnd());
    document.addEventListener('selectionchange', () => this.onSelectionChange());
    this.blocksEl.addEventListener('click', (e) => {
      const link = e.target.closest && e.target.closest('.mk[data-href]');
      if (link && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        window.open(link.dataset.href, '_blank', 'noopener');
      }
    });
  }

  load(page) {
    this.closeMenu();
    this.hideToolbar();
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

  block(id) {
    return this.page.blocks.find((b) => b.id === id);
  }

  rowEl(id) {
    return this.blocksEl.querySelector(`[data-id="${CSS.escape(id)}"]`);
  }

  textEl(id) {
    const row = this.rowEl(id);
    return row ? row.querySelector(':scope > .text') : null;
  }

  render(focus) {
    this.blocksEl.textContent = '';
    this.page.blocks.forEach((b, i) => this.blocksEl.appendChild(this.renderBlock(b, i)));
    if (focus) this.focusBlockId(focus.id, focus.offset, focus.cell, focus.end);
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
    if (b.type === 'table') {
      this.renderTable(b, row);
      return row;
    }
    if (b.type === 'image') this.renderImage(b, row);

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
    if (isRich(b)) {
      makeRichEditable(t);
      renderRuns(t, getRuns(b));
    } else {
      makeEditable(t);
      writeText(t, b.text);
    }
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

  // 화면 칸 → 블록 자료
  pull(b, t) {
    if (isRich(b)) setRuns(b, readRuns(t));
    else b.text = readText(t);
  }

  // ---------- 입력 ----------
  onInput(b, t) {
    this.pull(b, t);
    if (b.type === 'paragraph') {
      const sc = detectShortcut(b.text);
      if (sc) {
        const prefix = b.text.length - sc.rest.length;
        const rest = splitRuns(getRuns(b), prefix)[1];
        this.convert(b, sc.type, rest, sc.checked);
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

    if ((e.ctrlKey || e.metaKey) && isRich(b) && !e.altKey && this.shortcut(e, { id: b.id, cell: null }, t)) return;

    if (e.key === 'Enter') {
      if (b.type === 'code' && !(e.ctrlKey || e.metaKey)) return; // 코드 안에서는 줄바꿈
      if (e.shiftKey && b.type !== 'code') {
        if (isRich(b)) {
          e.preventDefault();
          this.lineBreak(b, t);
        }
        return; // Shift+Enter는 블록 안 줄바꿈
      }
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
    const wasShift = this.shiftEnter;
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
    if (e.inputType === 'insertLineBreak' && wasShift && isRich(b)) {
      e.preventDefault();
      this.lineBreak(b, t);
      return;
    }
    if (e.inputType === 'deleteContentBackward' && selectionCollapsed() && caretOffset(t) === 0) {
      e.preventDefault();
      this.backspaceAtStart(b);
      return;
    }
    // 브라우저가 서식 단추(굵게 등)를 직접 처리하지 않게: 우리 서식 막대로만
    if (/^format/.test(e.inputType)) e.preventDefault();
  }

  lineBreak(b, t) {
    insertPlainAtCaret('\n');
    ensureTrailingBr(t);
    this.pull(b, t);
    this.emit();
  }

  onPaste(e, b, t) {
    e.preventDefault();
    const file = pastedImage(e);
    if (file) {
      this.addImage(b, file);
      return;
    }
    const text = ((e.clipboardData && e.clipboardData.getData('text/plain')) || '').replace(/\r\n?/g, '\n');
    if (!text) return;
    const lines = text.split('\n');
    if (b.type === 'code' || lines.length === 1) {
      if (isRich(b)) {
        insertPlainAtCaret(text);
        ensureTrailingBr(t);
      } else {
        insertTextAtCaret(text);
      }
      this.pull(b, t);
      this.emit();
      return;
    }
    // 여러 줄은 줄마다 블록 하나로
    this.pull(b, t);
    const off = caretOffset(t) ?? b.text.length;
    const [before, after] = splitRuns(getRuns(b), off);
    setRuns(b, [...before, { t: lines[0] }]);
    const i = this.index(b.id);
    const added = lines.slice(1).map((line) => {
      const sc = detectShortcut(line);
      const nb = createBlock(sc ? sc.type : 'paragraph', sc ? sc.rest : line);
      if (sc && sc.type === 'todo') nb.checked = !!sc.checked;
      return nb;
    });
    const last = added[added.length - 1];
    const caret = last.text.length;
    if (isRich(last)) setRuns(last, [...getRuns(last), ...after]);
    else last.text += after.map((r) => r.t).join('');
    this.page.blocks.splice(i + 1, 0, ...added);
    this.render({ id: last.id, offset: caret });
    this.emit();
  }

  // ---------- 블록 바꾸기 ----------
  // rest: 새 블록에 남길 글 (서식 조각 목록)
  convert(b, type, rest = getRuns(b), checked) {
    if (type === 'image') {
      this.closeMenu();
      setRuns(b, []);
      this.pickImageFor(b); // 사진을 고르면 그때 이미지 블록으로 바뀐다
      return;
    }
    b.type = type;
    delete b.checked;
    delete b.rows;
    delete b.header;
    delete b.image;
    if (type === 'divider' || type === 'table') setRuns(b, []);
    else if (PLAIN_TYPES.has(type)) {
      b.text = rest.map((r) => r.t).join('');
      delete b.runs;
    } else setRuns(b, rest);
    if (type === 'todo') b.checked = !!checked;
    if (type === 'table') {
      b.rows = emptyRows();
      b.header = true;
    }
    this.closeMenu();
    if (type === 'divider' || type === 'table') {
      // 아래에 빈 줄이 없으면 하나 만들어서 이어 쓰기 쉽게
      const i = this.index(b.id);
      const next = this.page.blocks[i + 1];
      if (!(next && next.type === 'paragraph' && !next.text)) this.page.blocks.splice(i + 1, 0, createBlock('paragraph'));
      const after = this.page.blocks[i + 1];
      if (type === 'table') this.render({ id: b.id, cell: { r: 0, c: 0 }, offset: 0 });
      else this.render({ id: after.id, offset: 0 });
    } else {
      this.render({ id: b.id, offset: b.text.length });
    }
    this.emit();
  }

  splitBlock(b, t) {
    this.pull(b, t);
    if (b.type === 'image') {
      this.insertAfter(b.id, createBlock('paragraph')); // 사진 설명에서 Enter: 아래에 새 줄
      return;
    }
    const off = caretOffset(t) ?? b.text.length;
    if (LIST_TYPES.has(b.type) && b.text === '') {
      this.convert(b, 'paragraph', []);
      return;
    }
    const i = this.index(b.id);
    if (off === 0 && b.text !== '') {
      const nb = createBlock(LIST_TYPES.has(b.type) ? b.type : 'paragraph');
      this.page.blocks.splice(i, 0, nb);
      this.render({ id: b.id, offset: 0 });
    } else {
      const [a, rest] = splitRuns(getRuns(b), off);
      setRuns(b, a);
      const nb = createBlock(typeAfterEnter(b.type));
      setRuns(nb, rest);
      this.page.blocks.splice(i + 1, 0, nb);
      this.render({ id: nb.id, offset: 0 });
    }
    this.emit();
  }

  backspaceAtStart(b) {
    const i = this.index(b.id);
    if (b.type === 'image') {
      // 사진 설명 맨 앞에서 지우기: 사진은 그대로 두고 위 블록으로만 옮겨 간다
      if (i > 0) this.focusBlock(i - 1, Infinity);
      return;
    }
    if (b.type !== 'paragraph') {
      this.convert(b, 'paragraph', getRuns(b));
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
    if (prev.type === 'table') {
      // 표 아래 빈 줄은 지우고, 글이 있으면 표 마지막 칸으로만 옮겨 간다
      if (!b.text) {
        this.page.blocks.splice(i, 1);
        this.render({ id: prev.id, offset: Infinity, cell: 'last' });
        this.emit();
      } else {
        this.focusBlockId(prev.id, Infinity, 'last');
      }
      return;
    }
    const at = prev.text.length;
    if (isRich(prev)) setRuns(prev, [...getRuns(prev), ...getRuns(b)]);
    else prev.text += b.text;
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
    this.render({ id: target.id, offset: focusDir < 0 ? Infinity : 0, cell: focusDir < 0 ? 'last' : 'first' });
    this.emit();
  }

  // ---------- 이미지 ----------
  renderImage(b, row) {
    const fig = document.createElement('div');
    fig.className = 'img-wrap';
    const box = document.createElement('div');
    box.className = 'img-box';
    if (b.image.w && b.image.h) box.style.aspectRatio = `${b.image.w} / ${b.image.h}`;
    box.textContent = '사진 불러오는 중…';
    fig.appendChild(box);
    row.appendChild(fig);
    this.showImage(b, box);

    const tools = document.createElement('div');
    tools.className = 'table-tools img-tools';
    const tool = (label, fn, cls) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      if (cls) btn.classList.add(cls);
      btn.addEventListener('click', fn);
      tools.appendChild(btn);
    };
    tool('사진 바꾸기', () => this.pickImageFor(b, true));
    tool('사진 지우기', () => {
      if (confirm('이 사진을 지울까요?')) this.removeBlock(b.id, -1);
    }, 'danger');
    // 도구는 설명 칸 뒤에 붙인다 (renderBlock이 설명 칸을 먼저 붙인 뒤)
    queueMicrotask(() => row.appendChild(tools));
  }

  async showImage(b, box) {
    let url = null;
    try {
      url = await this.images.url(b.image.id);
    } catch (_) {
      url = null;
    }
    if (!box.isConnected) return;
    if (!url) {
      box.textContent = '사진은 인터넷에 연결되고 구글 로그인이 되면 보여요.';
      box.classList.add('missing');
      return;
    }
    const img = document.createElement('img');
    img.alt = b.text || '사진';
    img.src = url;
    img.loading = 'lazy';
    box.textContent = '';
    box.classList.remove('missing');
    box.style.aspectRatio = '';
    box.appendChild(img);
  }

  // 화면에 못 띄운 사진을 다시 불러 본다 (드라이브에서 받아 온 뒤)
  refreshImages() {
    for (const box of this.blocksEl.querySelectorAll('.img-box.missing')) {
      const b = this.block(box.closest('.block').dataset.id);
      if (b && b.image) {
        box.textContent = '사진 불러오는 중…';
        this.showImage(b, box);
      }
    }
  }

  async pickImageFor(b, replace = false) {
    let got = null;
    try {
      got = await this.images.pick();
    } catch (e) {
      alert(e.message || '사진을 넣지 못했어요.');
    }
    if (!got) {
      if (!replace) this.render({ id: b.id, offset: 0 });
      return;
    }
    this.setImage(b, got);
  }

  async addImage(b, file) {
    let got = null;
    try {
      got = await this.images.pick(file);
    } catch (e) {
      alert(e.message || '사진을 넣지 못했어요.');
      return;
    }
    if (!got) return;
    if (b.type === 'paragraph' && !b.text) this.setImage(b, got);
    else {
      const nb = createBlock('paragraph');
      this.page.blocks.splice(this.index(b.id) + 1, 0, nb);
      this.setImage(nb, got);
    }
  }

  setImage(b, got) {
    const wasImage = b.type === 'image' && b.image;
    b.type = 'image';
    if (!wasImage) b.text = '';
    delete b.runs;
    delete b.checked;
    b.image = { id: got.id, w: got.w, h: got.h };
    const i = this.index(b.id);
    const next = this.page.blocks[i + 1];
    if (!(next && next.type === 'paragraph' && !next.text)) this.page.blocks.splice(i + 1, 0, createBlock('paragraph'));
    this.render({ id: this.page.blocks[i + 1].id, offset: 0 });
    this.emit();
  }

  // ---------- 표 ----------
  renderTable(b, row) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    const table = document.createElement('table');
    table.className = 'tbl' + (b.header ? ' has-header' : '');
    const body = document.createElement('tbody');
    b.rows.forEach((cells, r) => {
      const tr = document.createElement('tr');
      cells.forEach((value, c) => {
        const td = document.createElement('td');
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.dataset.r = r;
        cell.dataset.c = c;
        makeRichEditable(cell);
        renderRuns(cell, cellRuns(value));
        cell.addEventListener('focus', () => (this.cellFocus = { id: b.id, r, c }));
        cell.addEventListener('input', () => {
          b.rows[r][c] = makeCell(readRuns(cell));
          this.emit();
        });
        cell.addEventListener('keydown', (e) => this.onCellKey(e, b, r, c, cell));
        cell.addEventListener('beforeinput', (e) => {
          if (e.inputType === 'insertParagraph' || (e.inputType === 'insertLineBreak' && !this.shiftEnter)) {
            e.preventDefault();
            this.cellDown(b, r, c);
          } else if (e.inputType === 'insertLineBreak') {
            e.preventDefault();
            this.cellLineBreak(b, r, c, cell);
          } else if (/^format/.test(e.inputType)) {
            e.preventDefault();
          }
          this.shiftEnter = false;
        });
        cell.addEventListener('paste', (e) => {
          e.preventDefault();
          const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
          if (/[\t\n]/.test(text.replace(/\r?\n$/, ''))) {
            b.rows = pasteGrid(b.rows, r, c, text); // 엑셀, 시트에서 복사한 표
            this.render({ id: b.id, cell: { r, c }, offset: Infinity });
            this.emit();
          } else {
            insertPlainAtCaret(text.replace(/\r?\n$/, ''));
            b.rows[r][c] = makeCell(readRuns(cell));
            this.emit();
          }
        });
        td.appendChild(cell);
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    table.appendChild(body);
    wrap.appendChild(table);
    row.appendChild(wrap);

    const tools = document.createElement('div');
    tools.className = 'table-tools';
    const tool = (label, title, fn) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', fn);
      tools.appendChild(btn);
      return btn;
    };
    const at = () => (this.cellFocus && this.cellFocus.id === b.id ? this.cellFocus : { r: b.rows.length - 1, c: b.rows[0].length - 1 });
    const redo = (rows, r, c) => {
      b.rows = rows;
      this.render({ id: b.id, cell: { r: Math.min(r, rows.length - 1), c: Math.min(c, rows[0].length - 1) }, offset: 0 });
      this.emit();
    };
    tool('+ 줄', '아래에 줄 추가', () => { const p = at(); redo(addRow(b.rows, p.r + 1), p.r + 1, p.c); });
    tool('+ 칸', '오른쪽에 칸 추가', () => { const p = at(); redo(addCol(b.rows, p.c + 1), p.r, p.c + 1); });
    tool('− 줄', '지금 줄 지우기', () => { const p = at(); redo(removeRow(b.rows, p.r), p.r, p.c); });
    tool('− 칸', '지금 칸 지우기', () => { const p = at(); redo(removeCol(b.rows, p.c), p.r, p.c); });
    const hb = tool(b.header ? '첫 줄 굵게 끄기' : '첫 줄 굵게', '첫 줄을 제목 줄로', () => {
      b.header = !b.header;
      this.render({ id: b.id, cell: at(), offset: 0 });
      this.emit();
    });
    hb.classList.add('wide');
    const del = tool('표 지우기', '표 지우기', () => {
      if (!isTableEmpty(b) && !confirm('이 표를 지울까요?')) return;
      this.removeBlock(b.id, -1);
    });
    del.classList.add('wide', 'danger');
    row.appendChild(tools);
  }

  cellLineBreak(b, r, c, cell) {
    insertPlainAtCaret('\n');
    ensureTrailingBr(cell);
    b.rows[r][c] = makeCell(readRuns(cell));
    this.emit();
  }

  onCellKey(e, b, r, c, cell) {
    if (e.isComposing) return;
    this.shiftEnter = e.key === 'Enter' && e.shiftKey;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && this.shortcut(e, { id: b.id, cell: { r, c } }, cell)) return;
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      this.cellLineBreak(b, r, c, cell);
      return;
    }
    const cols = b.rows[0].length;
    if (e.key === 'Tab') {
      e.preventDefault();
      let nr = r;
      let nc = c + (e.shiftKey ? -1 : 1);
      if (nc >= cols) { nc = 0; nr++; }
      if (nc < 0) { nc = cols - 1; nr--; }
      if (nr < 0) return;
      if (nr >= b.rows.length) {
        b.rows = addRow(b.rows);
        this.render({ id: b.id, cell: { r: nr, c: nc }, offset: 0 });
        this.emit();
        return;
      }
      this.focusBlockId(b.id, Infinity, { r: nr, c: nc });
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      this.cellDown(b, r, c);
      return;
    }
    if (e.key === 'ArrowUp' && caretOffset(cell) === 0) {
      e.preventDefault();
      if (r > 0) this.focusBlockId(b.id, Infinity, { r: r - 1, c });
      else {
        const i = this.index(b.id);
        if (i === 0) setCaret(this.titleEl, Infinity);
        else this.focusBlock(i - 1, Infinity);
      }
      return;
    }
    if (e.key === 'ArrowDown' && caretOffset(cell) === cellText(b.rows[r][c]).length) {
      e.preventDefault();
      if (r < b.rows.length - 1) this.focusBlockId(b.id, 0, { r: r + 1, c });
      else this.focusBlock(this.index(b.id) + 1, 0);
    }
  }

  // Enter: 바로 아래 칸으로, 마지막 줄이면 줄을 하나 늘린다
  cellDown(b, r, c) {
    if (r + 1 < b.rows.length) {
      this.focusBlockId(b.id, Infinity, { r: r + 1, c });
      return;
    }
    b.rows = addRow(b.rows);
    this.render({ id: b.id, cell: { r: r + 1, c }, offset: 0 });
    this.emit();
  }

  // ---------- 커서 ----------
  focusBlock(i, offset) {
    const b = this.page.blocks[i];
    if (b) this.focusBlockId(b.id, offset, offset === Infinity ? 'last' : 'first');
  }

  focusBlockId(id, offset, cell, end) {
    const row = this.rowEl(id);
    if (!row) return;
    const b = this.block(id);
    if (b && b.type === 'table') {
      let rc = cell;
      if (!rc || rc === 'first') rc = { r: 0, c: 0 };
      if (rc === 'last') rc = { r: b.rows.length - 1, c: b.rows[0].length - 1 };
      const el = row.querySelector(`.cell[data-r="${rc.r}"][data-c="${rc.c}"]`);
      if (el) {
        this.cellFocus = { id, r: rc.r, c: rc.c };
        setCaret(el, offset === Infinity ? readText(el).length : offset || 0);
      }
      return;
    }
    const t = row.querySelector(':scope > .text');
    if (!t) {
      row.focus();
      return;
    }
    const len = readText(t).length;
    const start = offset === Infinity ? len : Math.min(offset || 0, len);
    if (end !== undefined && end !== start) setSelection(t, start, Math.min(end, len));
    else setCaret(t, start);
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

  // ---------- 글자 서식 막대 ----------
  buildToolbar() {
    const bar = document.createElement('div');
    bar.className = 'fmt-bar';
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '글자 서식');
    const keep = (el) => {
      // 단추를 눌러도 고른 글자가 풀리지 않게
      el.addEventListener('pointerdown', (e) => e.preventDefault());
      el.addEventListener('mousedown', (e) => e.preventDefault());
    };
    keep(bar);
    const row1 = document.createElement('div');
    row1.className = 'fmt-row';
    const panel = document.createElement('div');
    panel.className = 'fmt-panel';
    panel.hidden = true;
    bar.append(row1, panel);

    const btn = (html, title, fn, cls = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fmt-btn ' + cls;
      b.innerHTML = html; // 고정된 글자만 (사용자 글 아님)
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', fn);
      row1.appendChild(b);
      return b;
    };
    this.fmtButtons = {
      b: btn('<b>B</b>', '굵게', () => this.toggleMark('b')),
      i: btn('<i>I</i>', '기울임', () => this.toggleMark('i')),
      u: btn('<u>U</u>', '밑줄', () => this.toggleMark('u')),
      s: btn('<s>S</s>', '취소선', () => this.toggleMark('s')),
    };
    btn('가<small>가</small>', '글자 크기', () => this.openPanel('size'), 'wide');
    btn('<span class="fmt-a">A</span>', '글자 색', () => this.openPanel('color'));
    btn('<span class="fmt-hl">A</span>', '배경 색', () => this.openPanel('bg'));
    btn('🔗', '링크', () => this.askLink());
    btn('지우기', '서식 지우기', () => this.clearFormat(), 'wide');

    this.bar = bar;
    this.panel = panel;
    document.body.appendChild(bar);
    window.addEventListener('scroll', () => this.placeToolbar(), true);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.placeToolbar());
  }

  openPanel(kind) {
    const p = this.panel;
    if (!p.hidden && p.dataset.kind === kind) {
      p.hidden = true;
      this.placeToolbar();
      return;
    }
    p.textContent = '';
    p.dataset.kind = kind;
    const choice = (label, onPick, swatch) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fmt-choice';
      if (swatch) {
        const s = document.createElement('span');
        s.className = 'swatch';
        s.dataset[kind === 'bg' ? 'bg' : 'color'] = swatch;
        s.textContent = 'A';
        b.appendChild(s);
      }
      b.appendChild(document.createTextNode(label));
      b.addEventListener('click', () => {
        onPick();
        p.hidden = true;
        this.placeToolbar();
      });
      p.appendChild(b);
    };
    if (kind === 'size') {
      choice('보통', () => this.setMark('size', null));
      for (const [k, v] of Object.entries(SIZES)) choice(v.label, () => this.setMark('size', k));
    } else {
      choice('기본', () => this.setMark(kind, null));
      for (const [k, v] of Object.entries(COLORS)) choice(v.label, () => this.setMark(kind, k), k);
    }
    p.hidden = false;
    this.placeToolbar();
  }

  // 단축키: Ctrl(또는 ⌘)+B 굵게, I 기울임, U 밑줄, K 링크. 처리했으면 true
  shortcut(e, target, el) {
    const k = e.key.toLowerCase();
    const map = { b: 'b', i: 'i', u: 'u' };
    if (!map[k] && k !== 'k') return false;
    e.preventDefault();
    const off = selectionOffsets(el);
    if (off && off.end > off.start) {
      this.saved = { ...target, start: off.start, end: off.end };
      if (k === 'k') this.askLink();
      else this.toggleMark(map[k]);
    }
    return true;
  }

  // 서식 막대가 고칠 곳: 본문 블록 글 또는 표 칸
  targetEl(s) {
    if (!s) return null;
    if (!s.cell) return this.textEl(s.id);
    const row = this.rowEl(s.id);
    return row && row.querySelector(`.cell[data-r="${s.cell.r}"][data-c="${s.cell.c}"]`);
  }

  targetRuns(s) {
    const b = s && this.block(s.id);
    if (!b) return null;
    if (s.cell) {
      const row = b.rows && b.rows[s.cell.r];
      return row && s.cell.c < row.length ? cellRuns(row[s.cell.c]) : null;
    }
    return isRich(b) ? getRuns(b) : null;
  }

  setTargetRuns(s, runs) {
    const b = this.block(s.id);
    if (s.cell) b.rows[s.cell.r][s.cell.c] = makeCell(runs);
    else setRuns(b, runs);
  }

  onSelectionChange() {
    if (!this.page) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const node = sel.anchorNode;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const t = el && el.closest && el.closest('.blocks .block > .text, .blocks .cell');
    if (!t || !this.blocksEl.contains(t)) return; // 다른 곳(서식 막대, 입력 창 등)은 무시
    const row = t.closest('.block');
    const b = this.block(row.dataset.id);
    const isCell = t.classList.contains('cell');
    if (!b || (!isCell && !isRich(b))) {
      this.hideToolbar();
      return;
    }
    const off = selectionOffsets(t);
    if (!off || off.end <= off.start) {
      this.hideToolbar();
      return;
    }
    const cell = isCell ? { r: Number(t.dataset.r), c: Number(t.dataset.c) } : null;
    this.saved = { id: b.id, cell, start: off.start, end: off.end };
    this.bar.hidden = false;
    this.refreshButtons();
    this.placeToolbar();
  }

  refreshButtons() {
    const s = this.saved;
    const runs = this.targetRuns(s);
    if (!runs) return;
    for (const k of ['b', 'i', 'u', 's']) this.fmtButtons[k].classList.toggle('on', allHave(runs, s.start, s.end, k));
  }

  placeToolbar() {
    if (!this.bar || this.bar.hidden || !this.saved) return;
    const t = this.targetEl(this.saved);
    if (!t) return;
    const sel = window.getSelection();
    let rect = null;
    if (sel && sel.rangeCount && t.contains(sel.anchorNode)) rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) rect = t.getBoundingClientRect();
    const narrow = window.innerWidth <= 760;
    const h = this.bar.offsetHeight || 44;
    const w = this.bar.offsetWidth || 320;
    // 휴대폰은 글자 아래 (위쪽엔 휴대폰 자체 복사 메뉴가 뜨므로), PC는 글자 위
    let top = narrow ? rect.bottom + 12 : rect.top - h - 8;
    if (!narrow && top < 56) top = rect.bottom + 8;
    const vv = window.visualViewport;
    const viewH = vv ? vv.height + vv.offsetTop : window.innerHeight;
    if (top + h > viewH - 4) top = Math.max(56, rect.top - h - 8);
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(6, Math.min(left, window.innerWidth - w - 6));
    this.bar.style.top = top + 'px';
    this.bar.style.left = left + 'px';
  }

  hideToolbar() {
    if (this.bar) {
      this.bar.hidden = true;
      this.panel.hidden = true;
    }
  }

  // 서식 바꾼 뒤 같은 글자를 다시 골라 둔다
  restyle(fn) {
    const s = this.saved;
    const el = this.targetEl(s);
    if (!s || !el || s.end <= s.start || !this.targetRuns(s)) return;
    this.setTargetRuns(s, readRuns(el)); // 방금 친 글자까지 먼저 반영
    const runs = fn(this.targetRuns(s), s.start, s.end);
    this.setTargetRuns(s, runs);
    renderRuns(el, this.targetRuns(s));
    setSelection(el, s.start, s.end);
    this.refreshButtons();
    this.emit();
  }

  toggleMark(key) {
    const s = this.saved;
    const runs = this.targetRuns(s);
    if (!runs) return;
    const on = allHave(runs, s.start, s.end, key);
    this.restyle((r, a, z) => applyMark(r, a, z, key, on ? null : true));
  }

  setMark(key, value) {
    this.restyle((runs, a, z) => applyMark(runs, a, z, key, value));
  }

  clearFormat() {
    this.restyle((runs, a, z) => clearMarks(runs, a, z));
  }

  askLink() {
    const s = this.saved;
    const runs = this.targetRuns(s);
    if (!runs) return;
    const cur = marksAt(runs, s.start).href || '';
    const input = prompt('링크 주소를 넣어 주세요. 비우면 링크를 없애요.', cur || 'https://');
    if (input === null) return;
    if (!input.trim() || input.trim() === 'https://') {
      this.setMark('href', null);
      return;
    }
    const href = safeHref(input);
    if (!href) {
      alert('http:// 또는 https://로 시작하는 주소만 넣을 수 있어요.');
      return;
    }
    this.setMark('href', href);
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
    const row = this.rowEl(b.id);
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
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // 커서를 지키려고
      btn.addEventListener('click', () => {
        const b = this.page.blocks.find((x) => x.id === this.menu.blockId);
        if (b) this.applyMenu(b, it.type);
      });
      el.appendChild(btn);
    });
  }

  applyMenu(b, type) {
    this.convert(b, type, []);
  }

  closeMenu() {
    if (this.menu) {
      this.menu.el.remove();
      this.menu = null;
    }
  }
}

export { BLOCK_TYPES };
