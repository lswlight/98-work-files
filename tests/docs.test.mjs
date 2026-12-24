// Word, PDF 읽기용 사본 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../js/store.js';
import { DriveClient, DOC_MIME, DOCX_MIME, PDF_MIME } from '../js/drive.js';
import { SyncEngine, DOC_QUIET_MS } from '../js/sync.js';
import { createPage, createBlock } from '../js/blocks.js';
import { pageToHtml, docName } from '../js/doc-html.js';
import { makeFakeDrive } from './fake-drive.mjs';

const T0 = Date.parse('2026-12-24T22:00:00+09:00');

function device(fake) {
  const store = new MemoryStore();
  const drive = new DriveClient({ getToken: async () => fake.token, fetchImpl: (...a) => fake.fetchImpl(...a) });
  const clock = { t: T0 };
  const engine = new SyncEngine({ store, drive, now: () => clock.t });
  return { store, engine, clock };
}

const all = (fake) => [...fake.files.values()];
const live = (list) => list.filter((f) => !f.trashed);
const copies = (fake, kind) => live(all(fake)).filter((f) => f.appProperties && f.appProperties.kind === kind);
const text = (f) => (typeof f.content === 'string' ? f.content : new TextDecoder().decode(f.content));

async function editPage(dev, id, fn) {
  const p = await dev.store.getPage(id);
  fn(p);
  p.updatedAt = dev.clock.t;
  await dev.store.putPage(p);
}

test('HTML로 바꾸기: 제목, 목록, 체크박스, 코드, 특수문자', () => {
  const p = createPage({ title: '회의 <메모> & 정리' });
  p.blocks = [
    createBlock('h2', '안건'),
    createBlock('bullet', '하나'),
    createBlock('bullet', '둘'),
    createBlock('numbered', '첫째'),
    Object.assign(createBlock('todo', '끝난 일'), { checked: true }),
    createBlock('todo', '남은 일'),
    createBlock('quote', '인용'),
    createBlock('code', 'if (a < b) {\n  x();\n}'),
    createBlock('divider'),
    createBlock('paragraph', '줄1\n줄2'),
  ];
  const html = pageToHtml(p);
  assert.ok(html.includes('<h1>회의 &lt;메모&gt; &amp; 정리</h1>'));
  assert.ok(html.includes('<h2>안건</h2>'));
  assert.ok(html.includes('<ul><li>하나</li><li>둘</li></ul><ol><li>첫째</li></ol>'));
  assert.ok(html.includes('☑ <s>끝난 일</s>'));
  assert.ok(html.includes('☐ 남은 일'));
  assert.ok(html.includes('if (a &lt; b) {\n  x();\n}'));
  assert.ok(html.includes('<hr>'));
  assert.ok(html.includes('줄1<br>줄2'));
  assert.ok(html.includes('읽기용 사본'));
  assert.ok(!/<script/i.test(pageToHtml(Object.assign(createPage({ title: '<script>x</script>' }), { blocks: [createBlock('paragraph', '<script>y</script>')] }))));
  assert.equal(docName(createPage({ title: '  ' })), '제목 없음');
  assert.equal(docName(createPage({ title: 'a\nb' })), 'a b');
  assert.equal(docName(createPage({ title: '1/2 보고서: 최종?' })), '1 2 보고서 최종');
});

test('저장한 페이지마다 "읽기용 문서" 폴더에 Word, PDF 하나씩, 임시 문서는 남지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '장보기', now: T0 - 60000 });
  p.blocks = [createBlock('todo', '우유')];
  await a.store.putPage(p);
  const r = await a.engine.sync();
  assert.equal(r.docsWritten, 2);
  const [docx] = copies(fake, 'docx');
  const [pdf] = copies(fake, 'pdf');
  assert.equal(docx.name, '장보기.docx');
  assert.equal(docx.mimeType, DOCX_MIME);
  assert.equal(docx.contentType, DOCX_MIME);
  assert.match(text(docx), new RegExp('^EXPORT\\(' + DOCX_MIME.replace(/\./g, '\\.') + '\\):.*우유'));
  assert.equal(pdf.name, '장보기.pdf');
  assert.equal(pdf.mimeType, PDF_MIME);
  assert.match(text(pdf), /^EXPORT\(application\/pdf\):.*우유/);
  assert.equal(all(fake).filter((f) => f.mimeType === DOC_MIME).length, 0); // 구글 문서는 안 남김
  const folder = fake.files.get(docx.parents[0]);
  assert.equal(folder.name, '읽기용 문서');
  assert.equal(fake.files.get(folder.parents[0]).name, '웹오피스');
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 0); // 바뀐 게 없으면 다시 만들지 않는다
});

test('고치는 중(15초 안)에는 기다렸다가 같은 파일을 새로 고친다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '일기', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  const ids = [copies(fake, 'docx')[0].id, copies(fake, 'pdf')[0].id];

  a.clock.t += 1000;
  await editPage(a, p.id, (x) => { x.title = '오늘 일기'; x.blocks[0].text = '맑음'; });
  a.clock.t += 2500;
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 1);
  assert.equal(r.docsWaiting, 1);
  assert.ok(!text(copies(fake, 'docx')[0]).includes('맑음'));

  a.clock.t += DOC_QUIET_MS;
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 2);
  const docx = copies(fake, 'docx');
  const pdf = copies(fake, 'pdf');
  assert.equal(docx.length, 1);
  assert.equal(pdf.length, 1);
  assert.deepEqual([docx[0].id, pdf[0].id], ids); // 새로 만들지 않고 같은 파일
  assert.equal(docx[0].name, '오늘 일기.docx');
  assert.ok(text(docx[0]).includes('맑음'));
  assert.ok(text(pdf[0]).includes('맑음'));
});

test('다른 기기에서도 같은 파일을 고치고, 둘로 늘지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const b = device(fake);
  const p = createPage({ title: '공용', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  await b.engine.sync();
  b.clock.t += 60000;
  await editPage(b, p.id, (x) => (x.blocks[0].text = 'PC에서 씀'));
  await b.engine.sync();
  b.clock.t += DOC_QUIET_MS;
  await b.engine.sync();
  a.clock.t += 120000;
  await a.engine.sync();
  assert.equal(copies(fake, 'docx').length, 1);
  assert.equal(copies(fake, 'pdf').length, 1);
  assert.ok(text(copies(fake, 'pdf')[0]).includes('PC에서 씀'));
});

test('페이지를 지우면 Word, PDF도 휴지통으로', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '지울 것', now: T0 - 60000 });
  const keep = createPage({ title: '남길 것', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.store.putPage(keep);
  await a.engine.sync();
  await editPage(a, p.id, (x) => (x.deleted = true));
  const r = await a.engine.sync();
  assert.equal(r.docsTrashed, 2);
  assert.deepEqual(copies(fake, 'docx').map((d) => d.name), ['남길 것.docx']);
  assert.equal(all(fake).find((d) => d.name === '지울 것.pdf').trashed, true); // 완전 삭제가 아니라 휴지통
});

test('예전 구글 문서 사본은 휴지통으로 옮기고 Word, PDF로 바꾼다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '옛 사본', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  const folderId = await a.store.getMeta('docsFolderId');
  // 앞 버전이 만든 구글 문서 사본 흉내
  fake.files.set('old1', { id: 'old1', name: '옛 사본', mimeType: DOC_MIME, parents: [folderId], appProperties: { kind: 'doc', pageId: p.id, v: '1' }, trashed: false, modifiedTime: new Date(T0).toISOString(), content: '' });
  fake.files.set('tmp1', { id: 'tmp1', name: '변환 중', mimeType: DOC_MIME, parents: [folderId], appProperties: { kind: 'tmp', pageId: p.id }, trashed: false, modifiedTime: new Date(T0).toISOString(), content: '' });
  a.clock.t += 60000;
  const r = await a.engine.sync();
  assert.equal(r.docsTrashed, 1);
  assert.equal(fake.files.get('old1').trashed, true);
  assert.equal(fake.files.has('tmp1'), false); // 끝나지 못한 임시 문서는 지운다
  assert.equal(copies(fake, 'docx').length, 1);
});

test('파일에서 고친 내용은 앱 글을 바꾸지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '원본', now: T0 - 60000 });
  p.blocks = [createBlock('paragraph', '앱 글')];
  await a.store.putPage(p);
  await a.engine.sync();
  const docx = copies(fake, 'docx')[0];
  docx.content = '고친 Word';
  docx.modifiedTime = new Date(T0 + 5000).toISOString();
  a.clock.t += 60000;
  const r = await a.engine.sync();
  assert.equal(r.downloaded, 0);
  assert.equal((await a.store.getPage(p.id)).blocks[0].text, '앱 글');
});

test('누가 사본을 지우면 다시 만든다, "읽기용 문서" 폴더를 지워도 다시 만든다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '튼튼', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  copies(fake, 'pdf')[0].trashed = true;
  const r = await a.engine.sync();
  assert.equal(r.docsWritten, 1); // PDF만 다시
  assert.equal(copies(fake, 'pdf').length, 1);

  const folderId = await a.store.getMeta('docsFolderId');
  fake.files.get(folderId).trashed = true;
  for (const f of all(fake)) if (f.parents && f.parents[0] === folderId) f.trashed = true;
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 2);
  assert.notEqual(await a.store.getMeta('docsFolderId'), folderId);
});

test('변환이 실패해도 글 저장은 그대로 되고 임시 문서는 지운다', async () => {
  const fake = makeFakeDrive();
  const base = fake.fetchImpl;
  fake.fetchImpl = async (url, opts) => {
    if (String(url).includes('/export')) return { ok: false, status: 500, json: async () => ({ error: { message: '서버 오류' } }) };
    return base(url, opts);
  };
  const a = device(fake);
  const p = createPage({ title: '중요', now: T0 - 60000 });
  await a.store.putPage(p);
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 1);
  assert.match(r.docError, /500/);
  assert.equal(copies(fake, 'docx').length, 0);
  assert.equal(all(fake).filter((f) => f.mimeType === DOC_MIME).length, 0);
});

test('손대지 않은 안내 페이지는 사본을 만들지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const w = createPage({ title: '시작하기', now: T0 - 60000 });
  w.localOnly = true;
  await a.store.putPage(w);
  await a.engine.sync();
  assert.equal(copies(fake, 'docx').length + copies(fake, 'pdf').length, 0);
});
