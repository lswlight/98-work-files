import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectShortcut, slashQuery, filterBlockTypes, typeAfterEnter, splitText, numberFor,
  searchPages, buildTree, descendantIds, sanitizePage, createPage, createBlock, pageForUpload,
} from '../js/blocks.js';

test('단축 입력 알아보기', () => {
  assert.deepEqual(detectShortcut('# '), { type: 'h1', rest: '' });
  assert.deepEqual(detectShortcut('## 안녕'), { type: 'h2', rest: '안녕' });
  assert.deepEqual(detectShortcut('### x'), { type: 'h3', rest: 'x' });
  assert.deepEqual(detectShortcut('- 사과'), { type: 'bullet', rest: '사과' });
  assert.deepEqual(detectShortcut('* 사과'), { type: 'bullet', rest: '사과' });
  assert.deepEqual(detectShortcut('1. 첫째'), { type: 'numbered', rest: '첫째' });
  assert.deepEqual(detectShortcut('[] 할 일'), { type: 'todo', rest: '할 일', checked: false });
  assert.deepEqual(detectShortcut('[ ] 할 일'), { type: 'todo', rest: '할 일', checked: false });
  assert.deepEqual(detectShortcut('[x] 끝'), { type: 'todo', rest: '끝', checked: true });
  assert.deepEqual(detectShortcut('> 인용'), { type: 'quote', rest: '인용' });
  assert.deepEqual(detectShortcut('```'), { type: 'code', rest: '' });
  assert.deepEqual(detectShortcut('---'), { type: 'divider', rest: '' });
  assert.equal(detectShortcut('#해시태그'), null);
  assert.equal(detectShortcut('그냥 글'), null);
  assert.equal(detectShortcut('2026년'), null);
});

test('"/" 메뉴 검색', () => {
  assert.equal(slashQuery('/'), '');
  assert.equal(slashQuery('/제목'), '제목');
  assert.equal(slashQuery('글/'), null);
  const all = filterBlockTypes('');
  assert.equal(all.length, 12);
  assert.ok(filterBlockTypes('사진').some((x) => x.type === 'image'));
  assert.ok(filterBlockTypes('표').some((x) => x.type === 'table'));
  assert.deepEqual(filterBlockTypes('제목').map((x) => x.type), ['h1', 'h2', 'h3']);
  assert.ok(filterBlockTypes('체크').some((x) => x.type === 'todo'));
  assert.ok(filterBlockTypes('todo').some((x) => x.type === 'todo'));
  assert.deepEqual(filterBlockTypes('없는말xyz'), []);
});

test('Enter 다음 블록 종류와 글 나누기', () => {
  assert.equal(typeAfterEnter('bullet'), 'bullet');
  assert.equal(typeAfterEnter('todo'), 'todo');
  assert.equal(typeAfterEnter('h1'), 'paragraph');
  assert.deepEqual(splitText('안녕하세요', 2), ['안녕', '하세요']);
  assert.deepEqual(splitText('abc', 99), ['abc', '']);
});

test('번호 목록 번호 매기기', () => {
  const b = ['numbered', 'numbered', 'paragraph', 'numbered'].map((t) => createBlock(t));
  assert.deepEqual([0, 1, 3].map((i) => numberFor(b, i)), [1, 2, 1]);
});

test('검색: 제목이 맞는 것 먼저, 지운 페이지 제외', () => {
  const a = createPage({ title: '회의록' });
  a.blocks = [createBlock('paragraph', '다음 주 타이어코드 회의')];
  const b = createPage({ title: '타이어코드 메모' });
  const c = createPage({ title: '지운 것 타이어코드' });
  c.deleted = true;
  const r = searchPages([a, b, c], '타이어코드');
  assert.deepEqual(r.map((x) => x.id), [b.id, a.id]);
  assert.ok(r[1].snippet.includes('타이어코드'));
  assert.deepEqual(searchPages([a], '   '), []);
});

test('페이지 나무 구조와 하위 페이지', () => {
  const root = createPage({ title: 'A', order: 2 });
  const root2 = createPage({ title: 'B', order: 1 });
  const kid = createPage({ title: 'A-1', parentId: root.id, order: 1 });
  const grand = createPage({ title: 'A-1-1', parentId: kid.id, order: 1 });
  const orphan = createPage({ title: '부모없음', parentId: 'nope', order: 3 });
  const tree = buildTree([root, root2, kid, grand, orphan]);
  assert.deepEqual(tree.map((n) => n.page.title), ['B', 'A', '부모없음']);
  assert.equal(tree[1].children[0].children[0].page.title, 'A-1-1');
  assert.deepEqual(descendantIds([root, kid, grand, root2], root.id).sort(), [kid.id, grand.id].sort());
  // 서로를 부모로 가리키는 이상한 자료에도 멈추지 않는다
  const x = createPage({ title: 'x' });
  const y = createPage({ title: 'y', parentId: x.id });
  x.parentId = y.id;
  assert.doesNotThrow(() => buildTree([x, y]));
  assert.doesNotThrow(() => descendantIds([x, y], x.id));
});

test('드라이브에서 받은 이상한 자료 다듬기', () => {
  const p = sanitizePage({ id: 'p1', title: 5, blocks: [{ type: 'script', text: '<img onerror=x>' }, null, { type: 'todo', text: 'a', checked: 1 }] });
  assert.equal(p.title, '');
  assert.equal(p.blocks[0].type, 'paragraph');
  assert.equal(p.blocks[0].text, '<img onerror=x>'); // 글자로만 보여 주고 HTML로 쓰지 않는다
  assert.equal(p.blocks[1].checked, true);
  assert.throws(() => sanitizePage({ title: 'x' }));
  assert.equal(sanitizePage({ id: 'p2' }).blocks.length, 1);
});

test('올릴 내용에는 기기 안 정보가 빠진다', () => {
  const p = createPage({ title: 't' });
  p.drive = { fileId: 'f1' };
  p.localOnly = true;
  const up = pageForUpload(p);
  assert.equal(up.drive, undefined);
  assert.equal(up.localOnly, undefined);
  assert.equal(up.app, 'web-office');
});
