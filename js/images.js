// 이미지 다루기: 고른 사진을 알맞은 크기로 줄이고, 화면과 사본에 쓸 모양으로 바꾼다

export const MAX_SIDE = 1600; // 긴 쪽이 이보다 크면 줄여서 올린다
export const KEEP_BYTES = 1.5 * 1024 * 1024; // 이보다 작고 크기도 알맞으면 원본 그대로
export const MAX_INPUT_BYTES = 30 * 1024 * 1024;
const OK_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export function fitSize(w, h, max = MAX_SIDE) {
  if (!w || !h) return { w: 0, h: 0 };
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

export function extFor(mime) {
  return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }[mime] || 'img';
}

// 브라우저에서: 사진 파일 → { blob, mime, w, h }
export async function prepareImage(file) {
  if (!file || !/^image\//.test(file.type || '')) throw new Error('이미지 파일만 넣을 수 있어요.');
  if (file.size > MAX_INPUT_BYTES) throw new Error('사진이 너무 커요(30MB까지).');
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch (_) {
    throw new Error('이 사진 형식은 열 수 없어요. JPG나 PNG로 넣어 주세요.');
  }
  const { width, height } = bmp;
  const fit = fitSize(width, height);
  if (OK_TYPES.includes(file.type) && file.size <= KEEP_BYTES && fit.w === width && fit.h === height) {
    bmp.close && bmp.close();
    return { blob: file, mime: file.type, w: width, h: height };
  }
  const canvas = document.createElement('canvas');
  canvas.width = fit.w;
  canvas.height = fit.h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // 투명한 곳은 흰색으로 (JPG는 투명을 못 씀)
  ctx.fillRect(0, 0, fit.w, fit.h);
  ctx.drawImage(bmp, 0, 0, fit.w, fit.h);
  bmp.close && bmp.close();
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
  if (!blob) throw new Error('사진을 줄이지 못했어요.');
  return { blob, mime: 'image/jpeg', w: fit.w, h: fit.h };
}

// Word, PDF 변환용 HTML에 넣을 data: 주소
export async function blobToDataUri(blob, mime) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return `data:${mime || blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}
