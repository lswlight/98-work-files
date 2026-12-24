// 아주 작은 zip 읽기 (외부 서버, 라이브러리 없이 브라우저 안에서 푼다)
// 지원: 압축 안 함(0), deflate(8), zip64, 압축 파일 안의 압축 파일(노션 큰 내보내기)

const td = new TextDecoder('utf-8');

function findEocd(view) {
  const min = Math.max(0, view.byteLength - 65557);
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  throw new Error('zip 파일이 아니거나 깨졌어요.');
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// zip 안 파일 목록: [{ name, size, read() → Promise<Uint8Array> }]
export function listZip(buffer) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const eocd = findEocd(view);
  let count = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && view.getUint32(loc, true) === 0x07064b50) {
      const z64 = Number(view.getBigUint64(loc + 8, true));
      if (view.getUint32(z64, true) === 0x06064b50) {
        count = Number(view.getBigUint64(z64 + 32, true));
        cdOffset = Number(view.getBigUint64(z64 + 48, true));
      }
    }
  }
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('zip 목록을 읽지 못했어요.');
    const method = view.getUint16(p + 10, true);
    let comp = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    let local = view.getUint32(p + 42, true);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
    // zip64 추가 정보
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = view.getUint16(e, true);
      const len = view.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = Number(view.getBigUint64(q, true)); q += 8; }
        if (comp === 0xffffffff) { comp = Number(view.getBigUint64(q, true)); q += 8; }
        if (local === 0xffffffff) { local = Number(view.getBigUint64(q, true)); }
      }
      e += 4 + len;
    }
    p = eEnd + commentLen;
    if (name.endsWith('/')) continue; // 폴더
    const at = local;
    entries.push({
      name,
      size,
      async read() {
        if (view.getUint32(at, true) !== 0x04034b50) throw new Error('zip 안 파일을 읽지 못했어요: ' + name);
        const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
        const data = u8.subarray(start, start + comp);
        if (method === 0) return data.slice();
        if (method === 8) return inflate(data);
        throw new Error('지원하지 않는 압축 방식이에요: ' + name);
      },
    });
  }
  return entries;
}

// 압축 파일 안에 압축 파일이 있으면 그것도 풀어서 한 목록으로
export async function listZipDeep(buffer, depth = 0) {
  const out = [];
  for (const e of listZip(buffer)) {
    if (/\.zip$/i.test(e.name) && depth < 3) {
      try {
        out.push(...(await listZipDeep(await e.read(), depth + 1)));
        continue;
      } catch (_) { /* 안 풀리면 그냥 파일로 둔다 */ }
    }
    out.push(e);
  }
  return out;
}
