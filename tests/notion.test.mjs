// 노션 가져오기 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { listZip, listZipDeep } from '../js/zip.js';
import { importNotion, markdownToBlocks, parseInline, parseCsv, titleFromName } from '../js/notion-import.js';
import { cellText } from '../js/blocks.js';
import { makeZip } from './zip-maker.mjs';

const H1 = '0123456789abcdef0123456789abcdef';
const H2 = 'fedcba9876543210fedcba9876543210';
const H3 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('zip 풀기: 압축, 무압축, 한글 이름, 압축 안 압축', async () => {
  const inner = makeZip({ '안쪽/파일.md': '# 안쪽' });
  const outer = makeZip({ '한글 이름.txt': '안녕하세요', 'raw.bin': new Uint8Array([1, 2, 3]), 'Part-1.zip': inner }, { store: false });
  const list = listZip(outer);
  assert.deepEqual(list.map((e) => e.name), ['한글 이름.txt', 'raw.bin', 'Part-1.zip']);
  assert.equal(new TextDecoder().decode(await list[0].read()), '안녕하세요');
  assert.deepEqual([...(await list[1].read())], [1, 2, 3]);
  const deep = await listZipDeep(outer);
  assert.deepEqual(deep.map((e) => e.name), ['한글 이름.txt', 'raw.bin', '안쪽/파일.md']);
  const stored = listZip(makeZip({ 'a.txt': 'abc' }, { store: true }));
  assert.equal(new TextDecoder().decode(await stored[0].read()), 'abc');
  assert.throws(() => listZip(new Uint8Array([1, 2, 3, 4])), /zip/);
});

test('파일 이름에서 노션 id 떼기', () => {
  assert.equal(titleFromName(`회의록 ${H1}.md`), '회의록');
  assert.equal(titleFromName(`폴더/할 일 목록 ${H2}_all.csv`), '할 일 목록');
  assert.equal(titleFromName('그냥.md'), '그냥');
});

test('글 안 꾸밈 읽기', () => {
  assert.deepEqual(parseInline('**굵게** 그리고 *기울임* ~~취소~~'), [
    { t: '굵게', b: true }, { t: ' 그리고 ' }, { t: '기울임', i: true }, { t: ' ' }, { t: '취소', s: true },
  ]);
  assert.deepEqual(parseInline('[네이버](https://naver.com) 와 [안쪽](%EC%95%88%EC%AA%BD%20abc.md)'), [
    { t: '네이버', href: 'https://naver.com/' }, { t: ' 와 안쪽' },
  ]);
  assert.deepEqual(parseInline('snake_case_name 그대로, `**코드**`, \\*별\\*'), [{ t: 'snake_case_name 그대로, **코드**, *별*' }]);
  assert.deepEqual(parseInline('***둘 다***'), [{ t: '둘 다', b: true, i: true }]);
});

test('Markdown 블록 읽기', () => {
  const md = [
    '# 프로젝트 계획',
    '',
    '첫 문단 첫 줄',
    '둘째 줄',
    '',
    '## 할 일',
    '- [ ] 남은 일',
    '- [x] 끝난 일',
    '- 글머리',
    '1. 번호',
    '> 인용 한 줄',
    '> 인용 두 줄',
    '',
    '---',
    '```js',
    'const a = 1;',
    '```',
    '| 이름 | 점수 |',
    '| --- | --- |',
    '| **철수** | 90 |',
    '| 영희 \\| B | 95 |',
    '',
    '<aside>',
    '💡 콜아웃 내용',
    '</aside>',
    '',
    '### 작은 제목',
    '끝',
  ].join('\n');
  const { title, blocks } = markdownToBlocks(md);
  assert.equal(title, '프로젝트 계획');
  const types = blocks.map((b) => b.type);
  assert.deepEqual(types, ['paragraph', 'h2', 'todo', 'todo', 'bullet', 'numbered', 'quote', 'divider', 'code', 'table', 'quote', 'h3', 'paragraph']);
  assert.equal(blocks[0].text, '첫 문단 첫 줄\n둘째 줄');
  assert.equal(blocks[2].checked, false);
  assert.equal(blocks[3].checked, true);
  assert.equal(blocks[6].text, '인용 한 줄\n인용 두 줄');
  assert.equal(blocks[8].text, 'const a = 1;');
  const table = blocks[9];
  assert.deepEqual(table.rows.map((r) => r.map(cellText)), [['이름', '점수'], ['철수', '90'], ['영희 | B', '95']]);
  assert.deepEqual(table.rows[1][0], [{ t: '철수', b: true }]);
  assert.equal(blocks[10].text, '💡 콜아웃 내용');
});

test('CSV 읽기: 따옴표, 줄바꿈, BOM', () => {
  assert.deepEqual(parseCsv('\uFEFF이름,메모\n"홍, 길동","줄1\n줄2"\n"따옴표 ""안""",x\n'), [
    ['이름', '메모'], ['홍, 길동', '줄1\n줄2'], ['따옴표 "안"', 'x'],
  ]);
});

test('노션 내보내기 zip 전체: 하위 페이지, 데이터베이스, 사진', async () => {
  const zip = makeZip({
    [`Export/업무 ${H1}.md`]: `# 업무\n\n업무 메모\n\n![사진.png](%EC%97%85%EB%AC%B4%20${H1}/%EC%82%AC%EC%A7%84.png)\n\n![](없는사진.png)`,
    [`Export/업무 ${H1}/사진.png`]: PNG,
    [`Export/업무 ${H1}/회의록 ${H2}.md`]: '# 회의록\n\n- 안건 하나',
    [`Export/업무 ${H1}/할 일 DB ${H3}.csv`]: '이름,상태\n보고서,진행 중\n',
    [`Export/업무 ${H1}/할 일 DB ${H3}_all.csv`]: '이름,상태\n보고서,진행 중\n견적,끝\n',
    [`Export/업무 ${H1}/할 일 DB ${H3}/보고서 ${H2.replace(/f/g, 'e')}.md`]: '# 보고서\n\n상태: 진행 중',
    'Export/__MACOSX/._x': 'junk',
  });
  const saved = [];
  const entries = await listZipDeep(zip);
  const { pages, root, stats } = await importNotion(entries, {
    now: Date.parse('2026-12-24T23:00:00+09:00'),
    saveImage: async (name, bytes) => {
      saved.push(name);
      assert.deepEqual(Buffer.from(bytes), PNG);
      return { id: 'img-' + saved.length, w: 1, h: 1 };
    },
  });
  assert.equal(root.title, '노션에서 가져옴 2026-12-24');
  const by = (t) => pages.find((p) => p.title === t);
  assert.ok(by('업무') && by('회의록') && by('할 일 DB') && by('보고서'));
  assert.equal(by('업무').parentId, root.id);
  assert.equal(by('회의록').parentId, by('업무').id);
  assert.equal(by('할 일 DB').parentId, by('업무').id);
  assert.equal(by('보고서').parentId, by('할 일 DB').id); // 데이터베이스 줄 페이지는 그 DB 밑으로
  // _all.csv가 있으면 그것을 쓴다 (2줄)
  assert.deepEqual(by('할 일 DB').blocks[0].rows.map((r) => r.map(cellText)), [['이름', '상태'], ['보고서', '진행 중'], ['견적', '끝']]);
  const imgs = by('업무').blocks.filter((b) => b.type === 'image');
  assert.equal(imgs.length, 1);
  assert.deepEqual(imgs[0].image, { id: 'img-1', w: 1, h: 1 });
  assert.equal(imgs[0].text, ''); // 파일 이름은 설명으로 안 씀
  assert.ok(by('업무').blocks.some((b) => b.text.includes('가져오지 못한 사진')));
  assert.deepEqual(saved, [`Export/업무 ${H1}/사진.png`]);
  assert.deepEqual(stats, { pages: 4, tables: 1, images: 1, missingImages: 1 });
  assert.equal(pages.length, 5);
});
