// 페이지를 구글 문서로 바꿀 HTML로 만든다 (드라이브가 HTML을 구글 문서로 변환해 줌)
import { getRuns, runsToHtml } from './marks.js';
import { cellRuns } from './blocks.js';

function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tableHtml(b) {
  const rows = b.rows || [];
  const cell = 'border:1px solid #bbbbbb;padding:4pt 6pt;vertical-align:top';
  const body = rows.map((r, i) => {
    const head = b.header && i === 0;
    const tds = r.map((c) => {
      const h = runsToHtml(cellRuns(c));
      return head
        ? `<td style="${cell};background:#f1f1ef"><b>${h}</b></td>`
        : `<td style="${cell}">${h || '&nbsp;'}</td>`;
    }).join('');
    return `<tr>${tds}</tr>`;
  }).join('');
  return `<table style="border-collapse:collapse">${body}</table><p>&nbsp;</p>`;
}

// images: Map(이미지 id → { src: data 주소, w, h }) 가 있으면 사본에 그림도 넣는다
export function pageToHtml(page, { images = new Map() } = {}) {
  const title = page.title || '제목 없음';
  const out = [];
  out.push(`<h1>${esc(title)}</h1>`);
  out.push('<p style="color:#888888;font-size:9pt">웹오피스 앱이 자동으로 만든 읽기용 사본이에요. 이 파일에서 고친 내용은 앱으로 돌아가지 않으니, 고치는 건 앱에서 해 주세요.</p>');
  let list = null; // 'ul' | 'ol'
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const b of page.blocks || []) {
    const want = b.type === 'bullet' ? 'ul' : b.type === 'numbered' ? 'ol' : null;
    if (want !== list) {
      close();
      if (want) {
        out.push(`<${want}>`);
        list = want;
      }
    }
    const t = b.text || '';
    const rich = runsToHtml(getRuns(b)); // 글자 서식까지 넣은 글
    switch (b.type) {
      case 'h1': out.push(`<h1>${rich}</h1>`); break;
      case 'h2': out.push(`<h2>${rich}</h2>`); break;
      case 'h3': out.push(`<h3>${rich}</h3>`); break;
      case 'bullet':
      case 'numbered': out.push(`<li>${rich}</li>`); break;
      case 'todo': out.push(`<p>${b.checked ? '☑' : '☐'} ${b.checked ? `<s>${rich}</s>` : rich}</p>`); break;
      case 'quote': out.push(`<blockquote><p style="color:#555555">${rich}</p></blockquote>`); break;
      case 'code': out.push(`<pre style="font-family:Consolas,monospace;background:#f3f3f3">${esc(t)}</pre>`); break;
      case 'divider': out.push('<hr>'); break;
      case 'table': out.push(tableHtml(b)); break;
      case 'image': {
        const img = b.image && images.get(b.image.id);
        if (img && /^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(img.src)) {
          const w = Math.min(600, img.w || 600);
          out.push(`<p><img src="${img.src}" width="${w}"></p>`);
        } else {
          out.push('<p style="color:#888888">[이미지]</p>');
        }
        if (t) out.push(`<p style="color:#666666;font-size:9pt">${esc(t)}</p>`);
        break;
      }
      default: out.push(`<p>${t ? rich : '&nbsp;'}</p>`);
    }
  }
  close();
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${out.join('')}</body></html>`;
}

// 드라이브 파일 이름에 쓰기 좋게 (줄바꿈 빼고, 너무 길면 자르기)
export function docName(page) {
  const t = (page.title || '제목 없음').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || '제목 없음';
  return t.length > 120 ? t.slice(0, 120) + '…' : t;
}
