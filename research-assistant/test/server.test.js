import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { createCollector } from '../lib/claude.js';
import { schemas } from '../lib/schemas.js';

const slide = (o) => ({ layout: 'statement', title: '標題', source_refs: [], derived: [], notes: '講稿', ...o });

function fakeClaude(overrides = {}) {
  const calls = [];
  const replies = {
    clarify: { understanding: '懂', questions: [{ question: '給誰看？', why: '', options: ['主管', '客戶'], recommended: 0 }] },
    plan: { title: '計畫', audience: '主管', assumptions: [], questions: [{ question: '一', why: '' }, { question: '二', why: '' }] },
    research: { answer: '答', gaps: [], findings: [
      { claim: '營收 57 億', kind: 'fact', source_title: 'A', source_url: 'https://a.com/1', source_date: '2026' },
      { claim: '營收 99 億', kind: 'fact', source_title: '假', source_url: 'https://fake.com', source_date: '' },
    ] },
    deck: { title: '簡報 <b>', slides: [slide({ title: '營收 57 億', source_refs: ['Q1-1'] }), slide({ title: '營收 88 億' })] },
    review: { main_point: '懂了', issues: [] },
    revise: { changes: [{ slide: 2, content: slide({ title: '<script>alert(1)</script>' }) }] },
    pitch: { one_line: '一句', argument: [], questions: [] },
  };
  const run = async (req) => {
    const stage = Object.keys(schemas).find((k) => schemas[k] === req.schema);
    calls.push({ stage, ...req });
    if (overrides[stage]) await overrides[stage](req, calls);
    return { data: structuredClone(replies[stage]), cost: 0.1, quota: null, searchText: '', pages: [{ url: 'https://a.com/1', text: '營收 57 億' }] };
  };
  return { run, calls };
}

async function boot(t, overrides) {
  const fake = fakeClaude(overrides);
  const dataDir = mkdtempSync(join(tmpdir(), 'ra-test-'));
  const app = createApp({ dataDir, run: fake.run });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (path, body, headers = {}) => fetch(`${base}/api/projects${path}`, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const until = async (id, status) => {
    for (let i = 0; i < 200; i++) {
      const p = app.store.get(id);
      if (p.status === status && !app.pipeline.isRunning(id)) return p;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`等不到 ${status}，停在 ${JSON.stringify([app.store.get(id).status, app.store.get(id).error])}`);
  };
  const start = async (mode) => (await (await post('', { topic: '測試題目', mode })).json()).id;
  return { ...fake, app, base, post, until, start, dataDir };
}

test('全自動：一路做完，假出處不採用，錯的數字會被改掉', async (t) => {
  const { start, until, calls, base } = await boot(t);
  const p = await until(await start('auto'), 'done');
  assert.deepEqual(calls.map((c) => c.stage), ['plan', 'research', 'research', 'deck', 'review', 'revise', 'pitch']);
  assert.deepEqual(p.research.Q1.findings.map((f) => f.grade), ['verified', 'unseen']);
  assert.ok(!calls.find((c) => c.stage === 'deck').prompt.includes('99 億'));
  assert.match(calls.find((c) => c.stage === 'revise').prompt, /第 2 頁：88 億 在研究裡找不到/);
  assert.ok(!calls.find((c) => c.stage === 'review').prompt.includes('測試題目'), '審稿的人不該看到題目');
  assert.deepEqual(p.checks, []);
  assert.deepEqual(calls.filter((c) => c.web).map((c) => c.stage), ['research', 'research'], '只有研究可以上網');

  const html = await (await fetch(`${base}/api/projects/${p.id}/export`)).text();
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(html.includes('https://a.com/1'));
});

test('半自動：停下來問、只查選的題目', async (t) => {
  const { start, until, post, calls } = await boot(t);
  const id = await start('guided');
  assert.equal((await until(id, 'waiting')).stage, 'clarify');
  assert.equal((await post(`/${id}/choose`, { ids: ['Q1'] })).status, 409);
  await post(`/${id}/answer`, { answers: { 0: '客戶' } });
  assert.equal((await until(id, 'waiting')).stage, 'plan');
  assert.match(calls.at(-1).prompt, /給誰看？ → 客戶/);
  await post(`/${id}/choose`, { ids: ['Q2'] });
  const p = await until(id, 'done');
  assert.deepEqual(Object.keys(p.research), ['Q2']);
});

test('有一題失敗時保留查好的，繼續只補查失敗的', async (t) => {
  let fail = true;
  const { start, until, post, calls } = await boot(t, {
    research: async (r) => { if (fail && r.prompt.includes('這一題：二')) throw new Error('額度用完'); },
  });
  const id = await start('auto');
  const p = await until(id, 'error');
  assert.match(p.error, /Q2：額度用完/);
  assert.deepEqual(Object.keys(p.research), ['Q1']);
  fail = false;
  await post(`/${id}/resume`, {});
  await until(id, 'done');
  assert.equal(calls.filter((c) => c.stage === 'research').length, 3);
});

test('可以停止；進行中不能改字', async (t) => {
  const { start, until, post, app } = await boot(t, {
    plan: ({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('已停止')))),
  });
  const id = await start('auto');
  assert.equal((await post(`/${id}/redo`, { stage: 'plan' })).status, 409);
  await post(`/${id}/stop`, {});
  assert.equal((await until(id, 'error')).error, '已停止');
  assert.equal(app.pipeline.isRunning(id), false);
});

test('改字後立刻重新核對，而且只能改已有的文字', async (t) => {
  const { start, until, post } = await boot(t);
  const id = await start('auto');
  await until(id, 'done');
  const edit = async (path, value) => post(`/${id}/edit`, { slide: 0, path, value });
  assert.match((await (await edit('title', '營收 60 億')).json()).checks[0].message, /60 億 在研究裡找不到/);
  for (const path of ['__proto__.x', 'constructor', 'source_refs', 'nope', 'title.0']) assert.equal((await edit(path, 'x')).status, 400, path);
});

test('擋掉其他網站和偽造主機名稱的請求', async (t) => {
  const { post, base } = await boot(t);
  assert.equal((await post('', { topic: '測試' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('', { topic: '測試' }, { 'content-type': 'text/plain' })).status, 415);
  const status = await new Promise((r) => request(`${base}/api/projects`, { headers: { host: 'evil.example' } }, (res) => { res.resume(); r(res.statusCode); }).end());
  assert.equal(status, 403);
});

test('重新啟動後，做到一半的可以繼續', async (t) => {
  const { start, until, app, dataDir, run } = await boot(t);
  const id = await start('auto');
  const p = await until(id, 'done');
  app.store.save({ ...p, status: 'running' });
  assert.equal(createApp({ dataDir, run }).store.get(id).status, 'error');
});

test('收集器：打不開和轉址的頁面不算開過', () => {
  const c = createCollector();
  const use = (id, url) => c.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'WebFetch', input: { url } }] } });
  const back = (id, content, is_error) => c.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
  use('1', 'https://ok.com'); back('1', [{ type: 'text', text: '內容' }]);
  use('2', 'https://no.com'); back('2', '403', true);
  use('3', 'https://re.com'); back('3', 'REDIRECT DETECTED: https://new.com');
  assert.deepEqual(c.out.pages, [{ url: 'https://ok.com', text: '內容' }]);
  c.push({ type: 'result', subtype: 'success', is_error: true, result: '請先登入' });
  assert.equal(c.out.error, '請先登入');
});
