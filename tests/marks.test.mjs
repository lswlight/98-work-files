// 글자 서식, 표 자료 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize, runsText, getRuns, setRuns, splitRuns, sliceRuns, applyMark, clearMarks, allHave, marksAt, safeHref, sanitizeRuns, runsToHtml,
} from '../js/marks.js';
import {
  createBlock, createPage, sanitizePage, pageText, searchPages, cleanRows, addRow, addCol, removeRow, removeCol, pasteGrid, isTableEmpty, pageForUpload,
} from '../js/blocks.js';
import { pageToHtml } from '../js/doc-html.js';

test('같은 서식 조각은 합치고 빈 조각은 버린다', () => {
  assert.deepEqual(normalize([{ t: '가' }, { t: '나' }, { t: '' , b: true }, { t: '다', b: true }]), [{ t: '가나' }, { t: '다', b: true }]);
  assert.deepEqual(normalize([{ t: 'x', b: 1, color: 'nope', size: 'huge' }]), [{ t: 'x', b: true }]);
});

test('범위에 굵게 켜고 끄기, 일부만 굵으면 "모두 굵음"이 아니다', () => {
  let r = [{ t: '안녕하세요 반가워요' }];
  r = applyMark(r, 0, 5, 'b', true);
  assert.deepEqual(r, [{ t: '안녕하세요', b: true }, { t: ' 반가워요' }]);
  assert.equal(allHave(r, 0, 5, 'b'), true);
  assert.equal(allHave(r, 3, 8, 'b'), false);
  r = applyMark(r, 2, 4, 'b', null);
  assert.deepEqual(r, [{ t: '안녕', b: true }, { t: '하세' }, { t: '요', b: true }, { t: ' 반가워요' }]);
  assert.equal(runsText(r), '안녕하세요 반가워요');
});

test('색, 크기, 배경, 링크를 겹쳐 쓰고 한 번에 지우기', () => {
  let r = [{ t: 'abcdef' }];
  r = applyMark(r, 1, 5, 'color', 'red');
  r = applyMark(r, 2, 4, 'bg', 'yellow');
  r = applyMark(r, 0, 6, 'size', 'l');
  assert.equal(marksAt(r, 3).bg, 'yellow');
  assert.equal(marksAt(r, 3).color, 'red');
  assert.equal(marksAt(r, 0).color, undefined);
  r = clearMarks(r, 0, 6);
  assert.deepEqual(r, [{ t: 'abcdef' }]);
});

test('Enter로 나누고 합쳐도 서식이 남는다', () => {
  const r = applyMark([{ t: '굵은글보통글' }], 0, 3, 'b', true);
  const [a, b] = splitRuns(r, 2);
  assert.deepEqual(a, [{ t: '굵은', b: true }]);
  assert.deepEqual(b, [{ t: '글', b: true }, { t: '보통글' }]);
  assert.deepEqual(normalize([...a, ...b]), r);
  assert.deepEqual(sliceRuns(r, 1, 4), [{ t: '은글', b: true }, { t: '보' }]);
});

test('블록에 서식이 없으면 runs를 빼서 예전 모양 그대로', () => {
  const b = createBlock('paragraph', '글');
  setRuns(b, [{ t: '그냥 글' }]);
  assert.equal(b.text, '그냥 글');
  assert.equal(b.runs, undefined);
  setRuns(b, [{ t: '그냥 ', }, { t: '굵게', b: true }]);
  assert.equal(b.text, '그냥 굵게');
  assert.equal(b.runs.length, 2);
  assert.deepEqual(getRuns({ text: '옛 글' }), [{ t: '옛 글' }]);
  assert.deepEqual(getRuns({ text: '' }), []);
});

test('링크는 http, https, mailto만 (javascript: 같은 건 막는다)', () => {
  assert.equal(safeHref('naver.com'), 'https://naver.com/');
  assert.equal(safeHref('https://a.com/x?y=1'), 'https://a.com/x?y=1');
  assert.equal(safeHref('mailto:a@b.com'), 'mailto:a@b.com');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,hi'), null);
  assert.equal(safeHref('그냥 글'), null);
});

test('드라이브에서 받은 서식은 글과 맞을 때만 쓴다', () => {
  assert.deepEqual(sanitizeRuns([{ t: 'a', b: true }, { t: 'b' }], 'ab'), [{ t: 'a', b: true }, { t: 'b' }]);
  assert.equal(sanitizeRuns([{ t: 'a', b: true }], 'ab'), null);
  assert.equal(sanitizeRuns([{ t: 'ab' }], 'ab'), null);
  assert.equal(sanitizeRuns('x', 'ab'), null);
  const p = sanitizePage({ id: 'p', blocks: [{ type: 'paragraph', text: 'hi', runs: [{ t: 'hi', i: true, href: 'javascript:x' }] }] });
  assert.deepEqual(p.blocks[0].runs, [{ t: 'hi', i: true }]);
  const old = sanitizePage({ id: 'p', blocks: [{ type: 'paragraph', text: 'old' }] });
  assert.equal(old.blocks[0].runs, undefined);
});

test('서식을 구글 문서용 HTML로', () => {
  const html = runsToHtml([{ t: '<굵게>', b: true, color: 'red' }, { t: ' 링크', href: 'https://a.com/' }, { t: '\n큰', size: 'xl', bg: 'yellow' }]);
  assert.ok(html.includes('<span style="color:#d44c47"><b>&lt;굵게&gt;</b></span>'));
  assert.ok(html.includes('<a href="https://a.com/"> 링크</a>'));
  assert.ok(html.includes('font-size:1.6em;background-color:#fbf3db'));
  assert.ok(html.includes('<br>큰'));
});

test('표 만들기, 줄과 칸 늘리고 줄이기', () => {
  const b = createBlock('table');
  assert.deepEqual(b.rows, [['', '', ''], ['', '', ''], ['', '', '']]);
  assert.equal(b.header, true);
  let r = [['a', 'b'], ['c', 'd']];
  r = addRow(r, 1);
  assert.deepEqual(r, [['a', 'b'], ['', ''], ['c', 'd']]);
  r = addCol(r, 1);
  assert.deepEqual(r, [['a', '', 'b'], ['', '', ''], ['c', '', 'd']]);
  r = removeRow(r, 1);
  r = removeCol(r, 1);
  assert.deepEqual(r, [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(removeRow([['x']], 0), [['x']]); // 마지막 한 칸은 남긴다
  assert.deepEqual(removeCol([['x']], 0), [['x']]);
});

test('엑셀, 시트에서 복사한 표 붙여 넣기', () => {
  const r = pasteGrid([['', ''], ['', '']], 1, 1, '이름\t점수\n철수\t90\n영희\t95\n');
  assert.deepEqual(r, [['', '', ''], ['', '이름', '점수'], ['', '철수', '90'], ['', '영희', '95']]);
});

test('이상한 표 자료도 네모반듯하게', () => {
  assert.deepEqual(cleanRows([['a'], ['b', 'c', 3], 'x', [null]]), [['a', '', ''], ['b', 'c', '3'], ['', '', '']]);
  assert.deepEqual(cleanRows(null), [['']]);
  const p = sanitizePage({ id: 'p', blocks: [{ type: 'table', text: 'junk', rows: [['1', '2'], ['3']] }] });
  assert.deepEqual(p.blocks[0].rows, [['1', '2'], ['3', '']]);
  assert.equal(p.blocks[0].text, '');
  assert.equal(p.blocks[0].header, true);
  assert.ok(isTableEmpty(createBlock('table')));
  assert.equal(isTableEmpty({ rows: [['', 'x']] }), false);
});

test('표 안 글도 검색되고 드라이브에 그대로 올라간다', () => {
  const p = createPage({ title: '성적' });
  const t = createBlock('table');
  t.rows = [['이름', '점수'], ['민수', '88']];
  p.blocks = [t];
  assert.ok(pageText(p).includes('민수 88'));
  assert.equal(searchPages([p], '민수').length, 1);
  assert.deepEqual(pageForUpload(p).blocks[0].rows, t.rows);
});

test('구글 문서 사본에 표와 서식이 나온다', () => {
  const p = createPage({ title: '보고' });
  const t = createBlock('table');
  t.rows = [['항목', '값'], ['<온도>', '25']];
  const para = createBlock('paragraph');
  setRuns(para, [{ t: '중요', b: true, color: 'red' }, { t: ' 메모' }]);
  p.blocks = [para, t];
  const html = pageToHtml(p);
  assert.ok(html.includes('<b>중요</b>'));
  assert.ok(html.includes('<table style="border-collapse:collapse">'));
  assert.ok(html.includes('<b>항목</b>'));
  assert.ok(html.includes('&lt;온도&gt;'));
  t.header = false;
  assert.ok(!pageToHtml(p).includes('<b>항목</b>'));
});

test('표 칸 안 글자 서식: 저장, 검색, 사본', async () => {
  const { cellText, cellRuns, makeCell } = await import('../js/blocks.js');
  assert.equal(makeCell([{ t: '그냥' }]), '그냥'); // 서식 없으면 예전처럼 문자열
  const fancy = makeCell([{ t: '빨강', color: 'red', b: true }, { t: ' 보통' }]);
  assert.ok(Array.isArray(fancy));
  assert.equal(cellText(fancy), '빨강 보통');
  assert.deepEqual(cellRuns('옛 칸'), [{ t: '옛 칸' }]);
  assert.deepEqual(cellRuns(''), []);

  const t = createBlock('table');
  t.rows = [['제목', '값'], [fancy, '3']];
  const p = createPage({ title: '칸 서식' });
  p.blocks = [t];
  assert.ok(pageText(p).includes('빨강 보통 3'));
  assert.ok(searchPages([p], '빨강').length === 1);
  const html = pageToHtml(p);
  assert.ok(html.includes('<span style="color:#d44c47"><b>빨강</b></span> 보통'));

  // 드라이브에서 받은 칸 서식 다듬기
  const clean = sanitizePage({ id: 'x', blocks: [{ type: 'table', rows: [[[{ t: 'a', i: true, href: 'javascript:1' }], [{ t: 'b' }], 5]] }] });
  assert.deepEqual(clean.blocks[0].rows[0], [[{ t: 'a', i: true }], 'b', '5']);
  // 줄, 칸 늘려도 서식 칸은 그대로
  const grown = addCol(addRow(t.rows, 1), 0);
  assert.equal(cellText(grown[2][1]), '빨강 보통');
});
