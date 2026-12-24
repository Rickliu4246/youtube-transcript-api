// 投影片的畫法。瀏覽器預覽和匯出的 HTML 共用同一份。
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const safeUrl = (u) => (/^https?:\/\//i.test(u ?? '') ? esc(u) : '');

export function renderSlide(slide, index, total, findings, editable = false) {
  const t = (path, value, tag = 'span', cls = '') => {
    if (value === undefined || value === '') return '';
    const edit = editable ? ` contenteditable="plaintext-only" spellcheck="false" data-path="${path}"` : '';
    return `<${tag}${cls ? ` class="${cls}"` : ''}${edit}>${esc(value)}</${tag}>`;
  };

  const bodies = {
    big_number: ({ big_number: b }) => b && `<div class="big">${t('big_number.value', b.value, 'strong')}<div>${t('big_number.label', b.label, 'p', 'big-label')}${t('big_number.context', b.context, 'p')}</div></div>`,
    bars: ({ bars: b }) => {
      if (!b?.items?.length) return '';
      const max = Math.max(...b.items.map((i) => i.value), 0) || 1;
      return `<div class="bars">${b.items.map((it, i) => `<div class="bar${it.highlight ? ' hot' : ''}">${t(`bars.items.${i}.label`, it.label, 'span', 'bar-label')}<div class="track"><i style="width:${Math.max(0, (it.value / max) * 78).toFixed(2)}%"></i><b>${t(`bars.items.${i}.value`, editable ? it.value : it.value.toLocaleString('en-US', { maximumFractionDigits: 6 }))}${esc(b.unit)}</b></div></div>`).join('')}</div>`;
    },
    compare: ({ compare: c }) => c && `<div class="compare">${['left', 'right'].map((k) => `<section>${t(`compare.${k}.heading`, c[k].heading, 'h3')}<ul>${c[k].points.map((x, i) => t(`compare.${k}.points.${i}`, x, 'li')).join('')}</ul></section>`).join('')}</div>`,
    timeline: ({ timeline: l }) => l && `<ol class="timeline">${l.map((x, i) => `<li>${t(`timeline.${i}.when`, x.when, 'b')}${t(`timeline.${i}.what`, x.what, 'p')}</li>`).join('')}</ol>`,
    points: ({ points: l }) => l && `<div class="points">${l.map((x, i) => `<section>${t(`points.${i}.heading`, x.heading, 'h3')}${t(`points.${i}.body`, x.body, 'p')}</section>`).join('')}</div>`,
    table: ({ table: b }) => b && `<table><thead><tr>${b.columns.map((c, i) => t(`table.columns.${i}`, c, 'th') || '<th></th>').join('')}</tr></thead><tbody>${b.rows.map((r, i) => `<tr>${r.map((c, j) => t(`table.rows.${i}.${j}`, c, 'td') || '<td></td>').join('')}</tr>`).join('')}</tbody></table>`,
  };
  const body = (slide.layout === 'closing' ? bodies.points : bodies[slide.layout])?.(slide) || '';

  const byId = new Map(findings.map((f) => [f.id, f]));
  const sources = [...new Map((slide.source_refs ?? []).map((id) => byId.get(id)).filter(Boolean).map((f) => [f.source_url, f])).values()];
  const cite = sources.slice(0, 3).map((f) => `<a href="${safeUrl(f.source_url)}" target="_blank" rel="noopener noreferrer">${f.kind === 'calc' ? '自行試算，依據 ' : ''}${esc(f.source_title)}${f.source_date ? `（${esc(f.source_date)}）` : ''}</a>`).join('；');

  return `<article class="slide ${esc(slide.layout)}"><header>${t('title', slide.title, 'h2')}${t('subtitle', slide.subtitle, 'p', 'subtitle')}</header><div class="body">${body}${t('takeaway', slide.takeaway, 'p', 'takeaway')}</div><footer><span>${cite ? `來源：${cite}${sources.length > 3 ? ` 等 ${sources.length} 項` : ''}` : ''}</span><span>${index + 1} / ${total}</span></footer></article>`;
}

/** 字放不下時縮小兩級；還是放不下就回報 false。 */
export function fitSlide(el) {
  const body = el.querySelector('.body');
  const overflow = () => body.scrollHeight > body.clientHeight + 2 || body.scrollWidth > body.clientWidth + 2;
  for (const k of [1, 0.88, 0.76]) {
    el.style.setProperty('--k', k);
    if (!overflow()) return true;
  }
  return false;
}

function presenter(fit) {
  const frames = [...document.querySelectorAll('.frame')];
  let at = Math.min(frames.length, Math.max(1, Number(location.hash.slice(1)) || 1)) - 1;
  const refit = () => document.querySelectorAll('.slide').forEach(fit);
  const show = (i) => {
    at = Math.min(frames.length - 1, Math.max(0, i));
    frames.forEach((f, j) => f.classList.toggle('on', j === at));
    history.replaceState(null, '', `#${at + 1}`);
    fit(frames[at].firstElementChild);
  };
  refit();
  document.body.classList.add('present');
  show(at);
  addEventListener('keydown', (e) => {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) show(at + 1);
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) show(at - 1);
    else if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(frames.length - 1);
    else if (e.key === 'n') document.body.classList.toggle('with-notes');
    else if (e.key === 'f') document.documentElement.requestFullscreen?.();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('a')) show(at + (e.clientX < innerWidth / 3 ? -1 : 1));
  });
}

export function exportHtml(deck, findings, css) {
  const frames = deck.slides.map((s, i) => `<div class="frame">${renderSlide(s, i, deck.slides.length, findings)}<aside>${esc(s.notes)}</aside></div>`).join('\n');
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(deck.title)}</title>
<style>${css}
body{margin:0;background:#10161d}
.frame{width:min(100vw,177.78vh);margin:0 auto}
.frame aside{display:none}
.present{min-height:100vh;display:grid;place-content:center}
.present .frame{display:none}.present .frame.on{display:block}
.with-notes .frame{width:min(100vw,124vh)}
.with-notes .frame aside{display:block;color:#dfe5ea;font:20px/1.7 var(--deck-font);padding:20px 24px}
@media print{@page{size:1280px 720px;margin:0}body{background:#fff}.present{display:block}.present .frame{display:block!important;width:1280px;height:720px;break-after:page;overflow:hidden}.frame aside{display:none!important}}
</style></head><body>
${frames}
<script>(${presenter})(${fitSlide})</script>
</body></html>`;
}
