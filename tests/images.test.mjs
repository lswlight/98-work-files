// 이미지 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../js/store.js';
import { DriveClient } from '../js/drive.js';
import { SyncEngine, IMAGE_ORPHAN_MS, DOC_QUIET_MS } from '../js/sync.js';
import { createPage, createBlock, sanitizePage, imageIdsOf, filterBlockTypes } from '../js/blocks.js';
import { fitSize, extFor, blobToDataUri } from '../js/images.js';
import { pageToHtml } from '../js/doc-html.js';
import { makeFakeDrive } from './fake-drive.mjs';

const T0 = Date.parse('2026-12-24T23:00:00+09:00');
const PNG1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

function device(fake) {
  const store = new MemoryStore();
  const drive = new DriveClient({ getToken: async () => fake.token, fetchImpl: (...a) => fake.fetchImpl(...a) });
  const clock = { t: T0 };
  const engine = new SyncEngine({ store, drive, now: () => clock.t });
  return { store, engine, clock };
}

function imagePage(id) {
  const p = createPage({ title: '사진 페이지', now: T0 - 60000 });
  const b = createBlock('paragraph', '설명 글');
  b.type = 'image';
  b.image = { id, w: 800, h: 600 };
  p.blocks = [createBlock('paragraph', '위 글'), b];
  return p;
}

const imgFiles = (fake) => [...fake.files.values()].filter((f) => f.appProperties && f.appProperties.kind === 'image' && !f.trashed);

test('크기 줄이기 계산, 파일 이름 끝', () => {
  assert.deepEqual(fitSize(4000, 3000), { w: 1600, h: 1200 });
  assert.deepEqual(fitSize(1000, 3000), { w: 533, h: 1600 });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600 });
  assert.equal(extFor('image/jpeg'), 'jpg');
  assert.equal(extFor('image/png'), 'png');
  assert.ok(filterBlockTypes('이미지').some((x) => x.type === 'image'));
});

test('이미지 블록 다듬기: 이상한 id는 글 블록으로', () => {
  const ok = sanitizePage({ id: 'p', blocks: [{ type: 'image', text: '설명', image: { id: 'abc-123', w: 10.4, h: 'x' } }] });
  assert.deepEqual(ok.blocks[0].image, { id: 'abc-123', w: 10, h: 0 });
  assert.equal(ok.blocks[0].text, '설명');
  const bad = sanitizePage({ id: 'p', blocks: [{ type: 'image', text: '설명', image: { id: '../../x' } }] });
  assert.equal(bad.blocks[0].type, 'paragraph');
  assert.deepEqual([...imageIdsOf([imagePage('i1'), Object.assign(imagePage('i2'), { deleted: true })])], ['i1']);
});

test('사진은 "이미지" 폴더에 올라가고, 다른 기기에서 받아 볼 수 있다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  const b = device(fake);
  const blob = new Blob([PNG1], { type: 'image/png' });
  await a.store.putImage({ id: 'img1', blob, mime: 'image/png', w: 1, h: 1 });
  await a.store.putPage(imagePage('img1'));
  const r = await a.engine.sync();
  assert.equal(r.imagesUploaded, 1);
  const [file] = imgFiles(fake);
  assert.equal(file.name, 'img-img1.png');
  assert.equal(fake.files.get(file.parents[0]).name, '이미지');
  assert.equal(fake.files.get(fake.files.get(file.parents[0]).parents[0]).name, '웹오피스');
  assert.ok(file.content instanceof Blob);
  // 페이지 파일에는 사진이 아니라 id만
  const pageFile = [...fake.files.values()].find((f) => f.name && f.name.startsWith('page-'));
  assert.ok(!pageFile.content.includes('base64'));
  assert.ok(pageFile.content.includes('img1'));
  // 다시 동기화해도 두 번 올리지 않는다
  assert.equal((await a.engine.sync()).imagesUploaded, 0);

  await b.engine.sync();
  assert.equal(await b.store.getImage('img1'), null); // 아직 안 받음 (볼 때 받는다)
  const got = await b.engine.loadImage('img1');
  assert.deepEqual(new Uint8Array(await got.blob.arrayBuffer()), PNG1);
  assert.ok((await b.store.getImage('img1')).blob); // 받은 건 기기에 보관
});

test('안 쓰는 사진은 하루 지나서 휴지통으로', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  await a.store.putImage({ id: 'img2', blob: new Blob([PNG1], { type: 'image/png' }), mime: 'image/png', w: 1, h: 1 });
  const p = imagePage('img2');
  await a.store.putPage(p);
  await a.engine.sync();
  const page = await a.store.getPage(p.id);
  page.blocks = page.blocks.filter((x) => x.type !== 'image');
  page.updatedAt = a.clock.t;
  await a.store.putPage(page);
  a.clock.t += 1000;
  const r = await a.engine.sync();
  assert.equal(r.imagesTrashed, 0); // 바로는 안 지운다
  assert.equal(imgFiles(fake).length, 1);
  a.clock.t += IMAGE_ORPHAN_MS + 1000;
  const r2 = await a.engine.sync();
  assert.equal(r2.imagesTrashed, 1);
  assert.equal(imgFiles(fake).length, 0);
});

test('Word, PDF 사본에 사진이 들어간다', async () => {
  const fake = makeFakeDrive();
  const a = device(fake);
  await a.store.putImage({ id: 'img3', blob: new Blob([PNG1], { type: 'image/png' }), mime: 'image/png', w: 1, h: 1 });
  await a.store.putPage(imagePage('img3'));
  a.clock.t += DOC_QUIET_MS;
  await a.engine.sync();
  const pdf = [...fake.files.values()].find((f) => f.appProperties && f.appProperties.kind === 'pdf');
  const text = new TextDecoder().decode(pdf.content);
  assert.ok(text.includes('<img src="data:image/png;base64,'));
  assert.ok(text.includes('설명 글'));
});

test('사본 HTML: 사진이 없으면 [이미지], 이상한 주소는 안 넣는다', async () => {
  const p = imagePage('img4');
  assert.ok(pageToHtml(p).includes('[이미지]'));
  const evil = new Map([['img4', { src: 'javascript:alert(1)', w: 10, h: 10 }]]);
  assert.ok(!pageToHtml(p, { images: evil }).includes('javascript'));
  const good = new Map([['img4', { src: await blobToDataUri(new Blob([PNG1]), 'image/png'), w: 1200, h: 900 }]]);
  assert.ok(pageToHtml(p, { images: good }).includes('width="600"'));
});
