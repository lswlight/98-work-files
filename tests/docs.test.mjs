// 구글 문서 읽기용 사본 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../js/store.js';
import { DriveClient, DOC_MIME } from '../js/drive.js';
import { SyncEngine, DOC_QUIET_MS } from '../js/sync.js';
import { createPage, createBlock } from '../js/blocks.js';
import { pageToHtml, docName } from '../js/doc-html.js';
import { makeFakeDrive } from './fake-drive.mjs';

const T0 = Date.parse('2026-12-24T22:00:00+09:00');

function device(fake) {
  const store = new MemoryStore();
  const drive = new DriveClient({ getToken: async () => fake.token, fetchImpl: fake.fetchImpl });
  const clock = { t: T0 };
  const engine = new SyncEngine({ store, drive, now: () => clock.t });
  return { store, engine, clock };
}

const docs = (fake) => [...fake.files.values()].filter((f) => f.mimeType === DOC_MIME);
const live = (list) => list.filter((f) => !f.trashed);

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
});

test('저장한 페이지마다 "읽기용 문서" 폴더에 구글 문서 1개', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '장보기', now: T0 - 60000 });
  p.blocks = [createBlock('todo', '우유')];
  await a.store.putPage(p);
  const r = await a.engine.sync();
  assert.equal(r.docsWritten, 1);
  const [doc] = docs(fake);
  assert.equal(doc.name, '장보기');
  assert.equal(doc.contentType, 'text/html; charset=UTF-8');
  assert.ok(doc.content.includes('우유'));
  const folder = fake.files.get(doc.parents[0]);
  assert.equal(folder.name, '읽기용 문서');
  const main = fake.files.get(folder.parents[0]);
  assert.equal(main.name, '웹오피스');
  // 바뀐 게 없으면 다시 쓰지 않는다
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 0);
});

test('고치는 중(15초 안)에는 기다렸다가 같은 문서를 새로 고친다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '일기', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  const docId = docs(fake)[0].id;

  a.clock.t += 1000;
  await editPage(a, p.id, (x) => { x.title = '오늘 일기'; x.blocks[0].text = '맑음'; });
  a.clock.t += 2500;
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 1);
  assert.equal(r.docsWaiting, 1);
  assert.ok(!docs(fake)[0].content.includes('맑음'));

  a.clock.t += DOC_QUIET_MS;
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 1);
  assert.equal(live(docs(fake)).length, 1);
  const doc = docs(fake)[0];
  assert.equal(doc.id, docId); // 새로 만들지 않고 같은 문서
  assert.equal(doc.name, '오늘 일기');
  assert.ok(doc.content.includes('맑음'));
});

test('다른 기기에서도 같은 문서를 고치고, 문서가 둘로 늘지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const b = device(fake);
  const p = createPage({ title: '공용', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  await b.engine.sync();
  assert.equal(live(docs(fake)).length, 1);

  b.clock.t += 60000;
  await editPage(b, p.id, (x) => (x.blocks[0].text = 'PC에서 씀'));
  await b.engine.sync();
  b.clock.t += DOC_QUIET_MS;
  await b.engine.sync();
  a.clock.t += 120000;
  await a.engine.sync();
  assert.equal(live(docs(fake)).length, 1);
  assert.ok(live(docs(fake))[0].content.includes('PC에서 씀'));
});

test('페이지를 지우면 문서도 휴지통으로', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const b = device(fake);
  const p = createPage({ title: '지울 것', now: T0 - 60000 });
  const keep = createPage({ title: '남길 것', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.store.putPage(keep);
  await a.engine.sync();
  await b.engine.sync();
  assert.equal(live(docs(fake)).length, 2);

  await editPage(a, p.id, (x) => (x.deleted = true));
  const r = await a.engine.sync();
  assert.equal(r.docsTrashed, 1);
  assert.deepEqual(live(docs(fake)).map((d) => d.name), ['남길 것']);
  const trashed = docs(fake).find((d) => d.name === '지울 것');
  assert.equal(trashed.trashed, true); // 완전 삭제가 아니라 휴지통

  const rb = await b.engine.sync();
  assert.equal(rb.docsTrashed, 0);
  assert.equal(live(docs(fake)).length, 1);
});

test('문서에서 고친 내용은 앱 글을 바꾸지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '원본', now: T0 - 60000 });
  p.blocks = [createBlock('paragraph', '앱 글')];
  await a.store.putPage(p);
  await a.engine.sync();
  const doc = docs(fake)[0];
  doc.content = '<p>문서에서 고침</p>';
  doc.modifiedTime = new Date(T0 + 5000).toISOString();
  a.clock.t += 60000;
  const r = await a.engine.sync();
  assert.equal(r.downloaded, 0);
  assert.equal((await a.store.getPage(p.id)).blocks[0].text, '앱 글');
});

test('누가 문서를 지우면 다시 만든다, "읽기용 문서" 폴더를 지워도 다시 만든다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const p = createPage({ title: '튼튼', now: T0 - 60000 });
  await a.store.putPage(p);
  await a.engine.sync();
  for (const d of docs(fake)) d.trashed = true;
  const r = await a.engine.sync();
  assert.equal(r.docsWritten, 1);
  assert.equal(live(docs(fake)).length, 1);

  const folderId = await a.store.getMeta('docsFolderId');
  fake.files.get(folderId).trashed = true;
  for (const d of docs(fake)) d.trashed = true;
  const r2 = await a.engine.sync();
  assert.equal(r2.docsWritten, 1);
  assert.notEqual(await a.store.getMeta('docsFolderId'), folderId);
});

test('문서 만들기가 실패해도 글 저장은 그대로 된다', async () => {
  const fake = makeFakeDrive();
  const base = fake.fetchImpl;
  fake.fetchImpl = async (url, opts) => {
    if (String(opts && opts.body).includes('text/html')) return { ok: false, status: 500, json: async () => ({ error: { message: '서버 오류' } }) };
    return base(url, opts);
  };
  const a = device(fake);
  const p = createPage({ title: '중요', now: T0 - 60000 });
  await a.store.putPage(p);
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 1);
  assert.match(r.docError, /500/);
  assert.equal(live(docs(fake)).length, 0);
});

test('손대지 않은 안내 페이지와 아직 안 올라간 페이지는 문서로 만들지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const w = createPage({ title: '시작하기', now: T0 - 60000 });
  w.localOnly = true;
  await a.store.putPage(w);
  await a.engine.sync();
  assert.equal(docs(fake).length, 0);
});
