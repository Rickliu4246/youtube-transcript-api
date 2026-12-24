import { esc, fitSlide, renderSlide, safeUrl } from './deck.js';

const $ = (s, el = document) => el.querySelector(s);
const rail = $('#rail');
const main = $('#main');
let project = null;
let stream = null;
let deferred = false;

const STEP = { clarify: '理解題目', plan: '拆題', research: '查資料', deck: '做簡報', review: '審稿和修改', pitch: '準備問答' };
const GRADE = { verified: '開過原文，數字相符', opened: '開過原文，數字請自己再對一次', search: '只在搜尋結果看過', calc: '研究員自己算的，不是來源原文', unseen: '找不到這個網址的瀏覽紀錄，不採用' };
const KIND = { estimate: '估計', opinion: '觀點', calc: '試算' };

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 5000);
}

async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`/api/projects${path}`, {
    method, ...(method !== 'GET' && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
  }).catch(() => { throw new Error('連不上研究助手，請確認終端機裡的程式還開著'); });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
const act = (action, body = {}) => api(`/${project.id}/${action}`, body).catch((e) => toast(e.message));

const NAMES = { five_hour: '5 小時額度', seven_day: '每週額度' };
function quotaHtml(windows) {
  if (!windows?.length) return '<div class="quota">Claude 額度：跑過一次就會顯示</div>';
  return `<div class="quota">${windows.map((w) => {
    const left = Math.max(0, Math.round((1 - w.used) * 100));
    const at = new Date(w.resetsAt * 1000).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    return `<div>${esc(NAMES[w.name] ?? w.name)}<br><b>剩 ${left}%</b><div class="meter${left < 15 ? ' low' : ''}"><i style="width:${left}%"></i></div>${esc(at)} 恢復</div>`;
  }).join('')}</div>`;
}

function renderRail(p, quota) {
  const n = p ? Object.values(p.research ?? {}).flatMap((r) => r.findings) : [];
  const opened = n.filter((f) => f.grade === 'verified' || f.grade === 'opened').length;
  const steps = p && [
    ['idea', '發想', p.plan ? `${p.plan.questions.length} 題` : '先問你，再拆題', p.clarify || p.plan, ['clarify', 'plan']],
    ['research', '研究', n.length ? `${n.length} 條，${opened} 條開過原文` : '查資料，附出處', p.research && n.length, ['research']],
    ['deck', '簡報', p.deck ? `${p.deck.slides.length} 頁` : '排頁、改字、匯出', p.deck, ['deck', 'review']],
    ['pitch', '提案', p.pitch ? `${p.pitch.questions.length} 題會被問` : '上台前走一遍', p.pitch, ['pitch']],
  ];
  rail.innerHTML = `<a class="brand" href="#">研究助手</a>${steps ? `<ol>${steps.map(([id, name, note, ready, stages]) => {
    const now = p.status !== 'done' && stages.includes(p.stage) ? 'now' : '';
    const inner = `<b>${name}</b><small>${esc(note)}</small>`;
    return ready ? `<li class="${now}"><a href="#${p.id}" data-jump="${id}">${inner}</a></li>` : `<li class="off ${now}">${inner}</li>`;
  }).join('')}</ol>` : ''}${quotaHtml(quota)}`;
}

async function renderHome() {
  const { projects, quota } = await api('');
  if (location.hash.length > 1) return;
  renderRail(null, quota);
  const state = { running: '進行中', waiting: '等你回答', error: '停住了', done: '完成' };
  main.innerHTML = `
    <form class="start">
      <h1><label for="topic">說一句話，你想研究什麼？</label></h1>
      <textarea id="topic" name="topic" required minlength="2" maxlength="2000" placeholder="例如：台灣的手搖飲市場飽和了嗎？現在加盟還划算嗎？"></textarea>
      <div class="row">
        <label>簡報頁數 <select name="slides"><option>8</option><option selected>10</option><option>15</option><option>20</option></select></label>
        <label>模型 <select name="preset"><option value="quality">品質優先（Opus）</option><option value="economy">省額度（Sonnet）</option></select></label>
      </div>
      <div class="row"><button class="primary" value="guided">開始，先問我幾題</button><button value="auto">不用問我，一路做到提案</button></div>
      <p class="soft">這句話會送給 Claude，也會拿去網路搜尋。不要放公司機密或別人的個資。</p>
    </form>
    ${projects.length ? `<section class="block"><h2>之前的研究</h2><ul class="past">${projects.map((p) => `<li><a href="#${p.id}">${esc(p.title || p.topic)}</a><small>${state[p.status]}　${new Date(p.createdAt).toLocaleDateString('zh-TW')}　<button class="link" data-delete="${p.id}">刪除</button></small></li>`).join('')}</ul></section>` : ''}`;
}

const redo = (stage, label = '重做') => (project.status === 'running' ? '' : `<button data-redo="${stage}">${label}</button>`);

function statusHtml(p) {
  if (p.status === 'running') {
    return `<section class="status" aria-live="polite"><div class="head"><b class="pulse">${STEP[p.stage]}中</b><button data-act="stop">停止</button></div><ul>${p.log.slice(-5).map((l) => `<li>${esc(l.text)}</li>`).join('')}</ul></section>`;
  }
  if (p.status === 'error') {
    return `<section class="status error"><b>${STEP[p.stage]}時停住了</b><p>${esc(p.error)}</p><div class="row"><button class="primary" data-act="resume">繼續</button></div></section>`;
  }
  return '';
}

function ideaHtml(p) {
  if (!p.clarify && !p.plan) return '';
  const asking = p.status === 'waiting' && p.stage === 'clarify';
  const choosing = p.status === 'waiting' && p.stage === 'plan';
  return `<section class="block" id="idea"><div class="head"><h2>發想</h2>${p.plan && !choosing ? redo('plan', '重新拆題') : ''}</div>
    ${p.clarify ? `<p>${esc(p.clarify.understanding)}</p>` : ''}
    ${asking ? `<form class="card" id="answers">${p.clarify.questions.map((q, i) => `<fieldset><legend>${esc(q.question)}</legend><p class="soft">${esc(q.why)}</p>
      ${q.options.map((o, j) => `<label class="pick"><input type="radio" name="q${i}" value="${esc(o)}" ${j === q.recommended ? 'checked' : ''}><span>${esc(o)}${j === q.recommended ? '（建議）' : ''}</span></label>`).join('')}
      <label class="pick"><input type="radio" name="q${i}" value=""><input type="text" name="other${i}" maxlength="500" placeholder="自己寫" aria-label="自己寫答案"></label></fieldset>`).join('')}
      <div class="row"><button class="primary">拆題</button></div></form>` : ''}
    ${p.plan ? `<form class="card" id="choose"><p><b>聽眾：</b>${esc(p.plan.audience)}</p>${p.plan.assumptions.length ? `<div><b>我先假設</b><ul class="tight">${p.plan.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : ''}
      <fieldset>${choosing ? '<legend>要查哪幾題？</legend>' : ''}${p.plan.questions.map((q) => `<label class="pick">${choosing ? `<input type="checkbox" name="ids" value="${q.id}" checked>` : `<b>${q.id}</b>`}<span>${esc(q.question)}<br><small class="soft">${esc(q.why)}</small></span></label>`).join('')}</fieldset>
      ${choosing ? '<div class="row"><button class="primary">開始查資料</button></div>' : ''}</form>` : ''}</section>`;
}

function researchHtml(p) {
  const done = (p.plan?.questions ?? []).filter((q) => p.research?.[q.id]);
  if (!done.length) return '';
  return `<section class="block" id="research"><div class="head"><h2>研究</h2>${redo('research', '全部重查')}</div>
    <p class="soft">畫螢光筆的，是程式確認過「開過原文，而且數字在原文裡」的資料。</p>
    ${done.map((q) => {
      const r = p.research[q.id];
      return `<div class="card"><h3>${esc(q.question)}</h3><p>${esc(r.answer)}</p>
        ${r.gaps.length ? `<details data-key="gap${q.id}"><summary>還缺 ${r.gaps.length} 項</summary><ul class="tight">${r.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></details>` : ''}
        <details data-key="${q.id}"><summary>${r.findings.length} 條資料</summary><ul class="findings">${r.findings.map((f) => {
          const url = safeUrl(f.source_url);
          const title = esc(f.source_title);
          return `<li class="${f.grade}">${f.grade === 'verified' ? `<mark>${esc(f.claim)}</mark>` : `<span>${esc(f.claim)}</span>`}<small>${KIND[f.kind] ? `${KIND[f.kind]}・` : ''}${GRADE[f.grade]}・${url ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}${f.source_date ? `（${esc(f.source_date)}）` : ''}</small></li>`;
        }).join('')}</ul></details></div>`;
    }).join('')}</section>`;
}

const findingsOf = (p) => Object.values(p.research ?? {}).flatMap((r) => r.findings).filter((f) => f.grade !== 'unseen');

function issuesHtml(checks, i, fits = true) {
  const list = checks.filter((c) => c.slide === i).map((c) => c.message);
  if (!fits) list.push('字放不下，請刪短一點');
  return list.length ? `<ul class="issues">${list.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '<p class="good">數字都有出處，字都放得下</p>';
}

function deckHtml(p) {
  if (!p.deck) return '';
  const { slides } = p.deck;
  const idle = p.status !== 'running';
  const f = findingsOf(p);
  return `<section class="block" id="deck"><div class="head"><h2>${slides.length} 頁簡報</h2><div class="row">${redo('deck', '重做簡報')}${redo('review', '再審一次')}<a href="/api/projects/${p.id}/export" download><button class="primary" type="button" tabindex="-1">下載 HTML 簡報</button></a></div></div>
    <p class="soft">${idle ? '點字就能直接改。' : '做完後就能改字。'}下載後用瀏覽器打開：方向鍵換頁，N 看講稿，F 全螢幕，列印可存成 PDF。</p>
    ${p.review ? `<details class="card" data-key="review"><summary>沒看過題目的 Claude 讀完後的理解</summary><p>${esc(p.review.main_point)}</p>${p.review.issues.length ? `<ul>${p.review.issues.map((x) => `<li>第 ${x.slide} 頁：${esc(x.problem)}</li>`).join('')}</ul>` : ''}<p class="soft">${p.review.revised.length ? `已依檢查和審稿修改第 ${p.review.revised.join('、')} 頁。` : '沒有需要修改的頁面。'}</p></details>` : ''}
    <div>${slides.map((s, i) => `<div class="sheet" data-slide="${i}"><div class="head"><b>第 ${i + 1} 頁</b>${idle ? `<div class="row"><button data-move="-1" ${i ? '' : 'disabled'}>往前</button><button data-move="1" ${i < slides.length - 1 ? '' : 'disabled'}>往後</button><button data-remove>刪除</button></div>` : ''}</div>
      <div class="frame">${renderSlide(s, i, slides.length, f, idle)}</div><div data-issues>${issuesHtml(p.checks, i)}</div>
      <details class="note" data-key="note${i}"><summary>講稿</summary><p${idle ? ' contenteditable="plaintext-only" data-path="notes"' : ''}>${esc(s.notes)}</p></details></div>`).join('')}</div></section>`;
}

function pitchHtml(p) {
  if (!p.pitch) return '';
  const byId = new Map(findingsOf(p).map((f) => [f.id, f]));
  return `<section class="block" id="pitch"><div class="head"><h2>提案</h2>${redo('pitch')}</div>
    <div class="card"><p class="soft">整份提案只講這一句</p><h3>${esc(p.pitch.one_line)}</h3></div>
    <div class="card"><h3>論證鏈</h3><ol>${p.pitch.argument.map((a) => `<li>${esc(a.claim)}<span class="soft">（第 ${a.slides.join('、')} 頁）</span>${a.missing ? `<br><small class="soft"><b>還缺：</b>${esc(a.missing)}</small>` : ''}</li>`).join('')}</ol></div>
    <div class="card"><h3>可能被問的 ${p.pitch.questions.length} 題</h3><dl class="qa">${p.pitch.questions.map((q) => `<div><dt>${esc(q.question)}</dt><dd>${esc(q.answer)}${q.source_refs.map((id) => byId.get(id)).filter((f) => f && safeUrl(f.source_url)).map((f) => `<br><small><a href="${safeUrl(f.source_url)}" target="_blank" rel="noopener noreferrer">${esc(f.source_title)}</a></small>`).join('')}</dd></div>`).join('')}</dl></div></section>`;
}

const fits = new Map();
function refreshIssues() {
  for (const sheet of document.querySelectorAll('.sheet')) {
    const i = Number(sheet.dataset.slide);
    $('[data-issues]', sheet).innerHTML = issuesHtml(project.checks, i, fits.get(i));
  }
}
function refit() {
  for (const sheet of document.querySelectorAll('.sheet')) fits.set(Number(sheet.dataset.slide), fitSlide($('.slide', sheet)));
  if (project?.deck) refreshIssues();
}

function renderProject() {
  // 正在改字時不要重畫，免得游標跑掉
  if (document.activeElement?.isContentEditable) { deferred = true; return; }
  deferred = false;
  const p = project;
  const open = new Set([...document.querySelectorAll('details[open]')].map((d) => d.dataset.key));
  renderRail(p, p.quota);
  main.innerHTML = `<header class="block"><h1>${esc(p.deck?.title || p.plan?.title || p.topic)}</h1><p class="soft">你說的是：${esc(p.topic)}</p></header>${statusHtml(p)}${ideaHtml(p)}${researchHtml(p)}${deckHtml(p)}${pitchHtml(p)}`;
  document.querySelectorAll('details').forEach((d) => { d.open = open.has(d.dataset.key); });
  fits.clear();
  refit();
}

function route() {
  stream?.close();
  project = null;
  main.innerHTML = '';
  const id = location.hash.slice(1);
  if (!id) return renderHome().catch((e) => toast(e.message));
  stream = new EventSource(`/api/projects/${id}/events`);
  stream.onmessage = (e) => { project = JSON.parse(e.data); renderProject(); };
  stream.onerror = () => { if (stream.readyState === EventSource.CLOSED && !project) { toast('找不到這份研究'); location.hash = ''; } };
}

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  if (e.target.matches('.start')) {
    e.submitter && (e.submitter.disabled = true);
    try {
      const { id } = await api('', { topic: form.get('topic'), slides: form.get('slides'), preset: form.get('preset'), mode: e.submitter?.value ?? 'guided' });
      location.hash = id;
    } catch (err) { toast(err.message); e.submitter && (e.submitter.disabled = false); }
  } else if (e.target.id === 'answers') {
    act('answer', { answers: Object.fromEntries(project.clarify.questions.map((_, i) => [i, form.get(`q${i}`) || form.get(`other${i}`) || ''])) });
  } else if (e.target.id === 'choose') {
    act('choose', { ids: form.getAll('ids') });
  }
});

document.addEventListener('input', (e) => {
  if (e.target.matches('.pick input[type=text]')) e.target.previousElementSibling.checked = true;
});

document.addEventListener('click', async (e) => {
  const el = e.target.closest('button, a');
  if (!el) return;
  const d = el.dataset;
  const slide = Number(el.closest('.sheet')?.dataset.slide);
  if (d.jump) { e.preventDefault(); document.getElementById(d.jump)?.scrollIntoView({ behavior: 'smooth' }); }
  else if (d.act) act(d.act);
  else if (d.redo) { if (confirm(`要重做「${STEP[d.redo]}」嗎？這一步和後面的結果會被新的取代，也會再用掉一些額度。`)) act('redo', { stage: d.redo }); }
  else if (d.move) act('move', { slide, by: Number(d.move) });
  else if ('remove' in d) { if (confirm(`刪除第 ${slide + 1} 頁？`)) act('remove', { slide }); }
  else if (d.delete) { if (confirm('刪除這份研究？刪掉就找不回來了。')) { await api(`/${d.delete}`, {}, 'DELETE').catch((err) => toast(err.message)); renderHome(); } }
  else if (el.closest('.slide [contenteditable]')) e.preventDefault();
});

document.addEventListener('focusin', (e) => { if (e.target.isContentEditable) e.target.dataset.before = e.target.textContent; });
document.addEventListener('keydown', (e) => {
  if (!e.target.isContentEditable) return;
  if (e.key === 'Escape') e.target.textContent = e.target.dataset.before;
  if (e.key === 'Escape' || (e.key === 'Enter' && !e.isComposing)) { e.preventDefault(); e.target.blur(); }
});
document.addEventListener('focusout', async (e) => {
  const el = e.target;
  if (!el.isContentEditable) return;
  const { before, path } = el.dataset;
  if (el.textContent !== before) {
    try {
      await api(`/${project.id}/edit`, { slide: Number(el.closest('.sheet').dataset.slide), path, value: el.textContent });
    } catch (err) { el.textContent = before; toast(err.message); }
  }
  setTimeout(() => { if (deferred) renderProject(); });
});

addEventListener('resize', () => { clearTimeout(refit.timer); refit.timer = setTimeout(refit, 150); });
addEventListener('hashchange', route);
document.fonts.ready.then(refit);
route();
