// 페이지를 구글 문서로 바꿀 HTML로 만든다 (드라이브가 HTML을 구글 문서로 변환해 줌)

function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function lines(text) {
  return esc(text).replace(/\n/g, '<br>');
}

export function pageToHtml(page) {
  const title = page.title || '제목 없음';
  const out = [];
  out.push(`<h1>${esc(title)}</h1>`);
  out.push('<p style="color:#888888;font-size:9pt">웹오피스 앱이 자동으로 만든 읽기용 사본이에요. 여기서 고친 내용은 앱으로 돌아가지 않으니, 고치는 건 앱에서 해 주세요.</p>');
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
    switch (b.type) {
      case 'h1': out.push(`<h1>${lines(t)}</h1>`); break;
      case 'h2': out.push(`<h2>${lines(t)}</h2>`); break;
      case 'h3': out.push(`<h3>${lines(t)}</h3>`); break;
      case 'bullet':
      case 'numbered': out.push(`<li>${lines(t)}</li>`); break;
      case 'todo': out.push(`<p>${b.checked ? '☑' : '☐'} ${b.checked ? `<s>${lines(t)}</s>` : lines(t)}</p>`); break;
      case 'quote': out.push(`<blockquote><p style="color:#555555">${lines(t)}</p></blockquote>`); break;
      case 'code': out.push(`<pre style="font-family:Consolas,monospace;background:#f3f3f3">${esc(t)}</pre>`); break;
      case 'divider': out.push('<hr>'); break;
      default: out.push(`<p>${t ? lines(t) : '&nbsp;'}</p>`);
    }
  }
  close();
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${out.join('')}</body></html>`;
}

// 드라이브 파일 이름에 쓰기 좋게 (줄바꿈 빼고, 너무 길면 자르기)
export function docName(page) {
  const t = (page.title || '제목 없음').replace(/\s+/g, ' ').trim() || '제목 없음';
  return t.length > 120 ? t.slice(0, 120) + '…' : t;
}
