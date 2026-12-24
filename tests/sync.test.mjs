import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../js/store.js';
import { DriveClient } from '../js/drive.js';
import { SyncEngine, isDirty } from '../js/sync.js';
import { createPage, createBlock } from '../js/blocks.js';
import { makeFakeDrive } from './fake-drive.mjs';

function device(fake, name) {
  const store = new MemoryStore();
  const drive = new DriveClient({ getToken: async () => fake.token, fetchImpl: fake.fetchImpl });
  let t = Date.parse('2026-12-24T09:00:00+09:00');
  const engine = new SyncEngine({ store, drive, now: () => (t += 1000) });
  return { name, store, drive, engine };
}

async function edit(dev, id, fn) {
  const p = await dev.store.getPage(id);
  fn(p);
  p.updatedAt = (p.updatedAt || 0) + 5000;
  await dev.store.putPage(p);
}

test('첫 저장: 폴더를 만들고 페이지마다 파일 하나', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const p = createPage({ title: '한글 제목 "따옴표" \'작은따옴표\'' });
  p.blocks = [createBlock('h1', '안녕'), createBlock('todo', '할 일')];
  await a.store.putPage(p);
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 1);
  const folder = [...fake.files.values()].find((f) => f.mimeType === 'application/vnd.google-apps.folder');
  assert.equal(folder.name, '웹오피스');
  const file = [...fake.files.values()].find((f) => f.name === `page-${p.id}.json`);
  assert.deepEqual(file.parents, [folder.id]);
  assert.equal(file.appProperties.pageId, p.id);
  const saved = JSON.parse(file.content);
  assert.equal(saved.title, p.title);
  assert.equal(saved.blocks[0].text, '안녕');
  const local = await a.store.getPage(p.id);
  assert.equal(isDirty(local), false);
  // 바뀐 게 없으면 다시 올리지 않는다
  const r2 = await a.engine.sync();
  assert.equal(r2.uploaded, 0);
  assert.equal(r2.downloaded, 0);
});

test('다른 기기에서 받아 오고, 고친 것만 올린다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const b = device(fake, '회사 PC');
  const pages = [1, 2, 3, 4, 5].map((i) => createPage({ title: '페이지' + i, order: i }));
  for (const p of pages) await a.store.putPage(p);
  await a.engine.sync();

  const rb = await b.engine.sync();
  assert.equal(rb.downloaded, 5); // 여러 쪽으로 나뉜 목록도 다 받음
  assert.equal((await b.store.getAllPages()).length, 5);
  assert.equal((await b.store.getMeta('folderId')), await a.store.getMeta('folderId'));

  await edit(b, pages[2].id, (p) => (p.blocks[0].text = 'PC에서 고침'));
  const rb2 = await b.engine.sync();
  assert.equal(rb2.uploaded, 1);

  const ra = await a.engine.sync();
  assert.equal(ra.downloaded, 1);
  assert.equal((await a.store.getPage(pages[2].id)).blocks[0].text, 'PC에서 고침');
});

test('두 기기에서 같은 페이지를 고치면 둘 다 남는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const b = device(fake, '회사 PC');
  const p = createPage({ title: '메모' });
  await a.store.putPage(p);
  await a.engine.sync();
  await b.engine.sync();

  await edit(a, p.id, (x) => (x.blocks[0].text = '휴대폰 내용'));
  await edit(b, p.id, (x) => (x.blocks[0].text = 'PC 내용'));
  await b.engine.sync(); // PC가 먼저 올림
  const ra = await a.engine.sync();
  assert.equal(ra.conflicts, 1);
  const all = await a.store.getAllPages();
  assert.equal(all.length, 2);
  const orig = all.find((x) => x.id === p.id);
  const copy = all.find((x) => x.id !== p.id);
  assert.equal(orig.blocks[0].text, 'PC 내용');
  assert.equal(copy.blocks[0].text, '휴대폰 내용');
  assert.match(copy.title, /충돌 사본/);
  // 사본도 드라이브에 올라가서 PC에서도 보인다
  await b.engine.sync();
  assert.equal((await b.store.getAllPages()).length, 2);
});

test('지우기: 드라이브는 휴지통으로, 다른 기기에서도 사라짐', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const b = device(fake, '회사 PC');
  const p = createPage({ title: '지울 것' });
  const keep = createPage({ title: '남길 것' });
  await a.store.putPage(p);
  await a.store.putPage(keep);
  await a.engine.sync();
  await b.engine.sync();

  await edit(a, p.id, (x) => (x.deleted = true));
  const ra = await a.engine.sync();
  assert.equal(ra.deletedRemote, 1);
  assert.equal(await a.store.getPage(p.id), null);
  const f = [...fake.files.values()].find((x) => x.name === `page-${p.id}.json`);
  assert.equal(f.trashed, true); // 완전 삭제가 아님

  const rb = await b.engine.sync();
  assert.equal(rb.deletedLocal, 1);
  assert.deepEqual((await b.store.getAllPages()).map((x) => x.title), ['남길 것']);
});

test('다른 기기에서 지웠는데 이 기기에서 고쳤으면 지우지 않고 다시 올린다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const b = device(fake, '회사 PC');
  const p = createPage({ title: '아슬아슬' });
  await a.store.putPage(p);
  await a.engine.sync();
  await b.engine.sync();
  await edit(a, p.id, (x) => (x.deleted = true));
  await a.engine.sync();
  await edit(b, p.id, (x) => (x.blocks[0].text = '지우기 전에 고침'));
  const rb = await b.engine.sync();
  assert.equal(rb.deletedLocal, 0);
  assert.equal(rb.uploaded, 1);
  await a.engine.sync();
  assert.equal((await a.store.getPage(p.id)).blocks[0].text, '지우기 전에 고침');
});

test('손대지 않은 안내 페이지는 올리지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const w = createPage({ title: '시작하기' });
  w.localOnly = true;
  await a.store.putPage(w);
  const r = await a.engine.sync();
  assert.equal(r.uploaded, 0);
  assert.equal([...fake.files.values()].filter((f) => f.name.startsWith('page-')).length, 0);
});

test('드라이브 폴더를 사람이 지웠으면 새로 만들어 다시 올린다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const p = createPage({ title: '살아남기' });
  await a.store.putPage(p);
  await a.engine.sync();
  const oldFolder = await a.store.getMeta('folderId');
  fake.files.delete(oldFolder);
  for (const f of fake.files.values()) f.trashed = true;
  await edit(a, p.id, (x) => (x.title = '살아남기 2'));
  await a.engine.sync();
  const newFolder = await a.store.getMeta('folderId');
  assert.notEqual(newFolder, oldFolder);
  const live = [...fake.files.values()].filter((f) => !f.trashed && f.name.startsWith('page-'));
  assert.equal(live.length, 1);
  assert.deepEqual(live[0].parents, [newFolder]);
});

test('폴더를 휴지통에 넣어도 기기 안 글은 지우지 않고 새 폴더에 다시 올린다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const pages = [createPage({ title: '하나' }), createPage({ title: '둘' })];
  for (const p of pages) await a.store.putPage(p);
  await a.engine.sync();
  const oldFolder = await a.store.getMeta('folderId');
  for (const f of fake.files.values()) f.trashed = true; // 폴더째 휴지통
  const r = await a.engine.sync();
  assert.equal(r.deletedLocal, 0);
  assert.equal(r.uploaded, 2);
  assert.equal((await a.store.getAllPages()).length, 2);
  assert.notEqual(await a.store.getMeta('folderId'), oldFolder);
});

test('폴더를 다시 만든 뒤 다른 기기가 와도 같은 내용이면 충돌 사본을 만들지 않는다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  const b = device(fake, '회사 PC');
  await a.store.putPage(createPage({ title: '같은 글' }));
  await a.engine.sync();
  await b.engine.sync();
  for (const f of fake.files.values()) f.trashed = true;
  await a.engine.sync();
  const rb = await b.engine.sync();
  assert.equal(rb.conflicts, 0);
  assert.equal((await b.store.getAllPages()).length, 1);
  assert.equal([...fake.files.values()].filter((f) => !f.trashed && f.name.startsWith('page-')).length, 1);
});

test('로그인이 끝나면(401) 오류를 알려 주고 기기 안 글은 그대로', async () => {
  const fake = makeFakeDrive();
  const store = new MemoryStore();
  const drive = new DriveClient({ getToken: async () => 'expired', fetchImpl: fake.fetchImpl });
  const engine = new SyncEngine({ store, drive });
  const p = createPage({ title: '안전' });
  await store.putPage(p);
  await assert.rejects(engine.sync(), (e) => e.status === 401);
  assert.equal((await store.getPage(p.id)).title, '안전');
});

test('토큰이 없으면 드라이브를 부르지 않는다', async () => {
  const fake = makeFakeDrive();
  const drive = new DriveClient({ getToken: async () => null, fetchImpl: fake.fetchImpl });
  await assert.rejects(drive.findFolder('웹오피스'), (e) => e.status === 401);
  assert.equal(fake.calls.length, 0);
});

test('동시에 두 번 눌러도 한 번만 돈다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake, '휴대폰');
  await a.store.putPage(createPage({ title: 'x' }));
  const [r1, r2] = await Promise.all([a.engine.sync(), a.engine.sync()]);
  assert.equal(r1, r2);
  assert.equal([...fake.files.values()].filter((f) => f.name.startsWith('page-')).length, 1);
});
