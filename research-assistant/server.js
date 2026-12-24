import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClaude } from './lib/claude.js';
import { createPipeline, recheck, STAGES } from './lib/pipeline.js';
import { usableFindings } from './lib/prompts.js';
import { createStore } from './lib/store.js';
import { exportHtml } from './public/deck.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const FILES = { '/': 'index.html', '/app.js': 'app.js', '/app.css': 'app.css', '/deck.js': 'deck.js', '/deck.css': 'deck.css' };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (ok, status, message) => { if (!ok) throw new HttpError(status, message); };

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    need(body.length < 100_000, 413, '內容太長');
  }
  try { return JSON.parse(body || '{}'); } catch { throw new HttpError(400, '格式錯誤'); }
}

/** 只允許改「已經存在的文字或長條數值」。 */
export function editSlide(slide, path, value) {
  const keys = String(path).split('.');
  let target = slide;
  for (const k of keys.slice(0, -1)) {
    need(target && typeof target === 'object' && Object.hasOwn(target, k), 400, '找不到要改的欄位');
    target = target[k];
  }
  const last = keys.at(-1);
  need(target && typeof target === 'object' && Object.hasOwn(target, last), 400, '找不到要改的欄位');
  if (typeof target[last] === 'number') {
    const n = Number(String(value).replace(/,/g, ''));
    need(String(value).trim() && Number.isFinite(n) && n >= 0, 400, '這裡要填 0 以上的數字');
    target[last] = n;
  } else {
    need(typeof target[last] === 'string' && typeof value === 'string', 400, '這個欄位不能改');
    target[last] = value.replace(/\s*\n\s*/g, ' ').trim().slice(0, 2000);
  }
}

export function createApp({ dataDir, run = runClaude }) {
  const store = createStore(dataDir);
  const listeners = new Map();
  const view = (p) => ({ ...p, quota: pipeline.quota.windows });
  const send = (p) => {
    for (const res of listeners.get(p.id) ?? []) res.write(`data: ${JSON.stringify(view(p))}\n\n`);
  };
  const pipeline = createPipeline({ store, run, notify: send });

  const find = (id) => {
    const p = store.get(id);
    need(p, 404, '找不到這份研究');
    return p;
  };
  const idle = (p) => need(!pipeline.isRunning(p.id), 409, '還在進行中，先等它做完或按停止');

  const actions = {
    answer(p, { answers }) {
      need(p.status === 'waiting' && p.stage === 'clarify', 409, '現在不需要回答');
      need(answers && typeof answers === 'object', 400, '缺少回答');
      const clean = {};
      p.clarify.questions.forEach((_, i) => {
        if (typeof answers[i] === 'string' && answers[i].trim()) clean[i] = answers[i].trim().slice(0, 500);
      });
      pipeline.answer(p, clean);
    },
    choose(p, { ids }) {
      need(p.status === 'waiting' && p.stage === 'plan', 409, '現在不需要選題');
      need(Array.isArray(ids) && p.plan.questions.some((q) => ids.includes(q.id)), 400, '至少選一題');
      pipeline.choose(p, ids);
    },
    resume(p) {
      need(p.status === 'error', 409, '沒有需要繼續的步驟');
      pipeline.resume(p);
    },
    redo(p, { stage }) {
      need(STAGES.includes(stage) && p[stage], 400, '這一步還沒做過');
      pipeline.redo(p, stage);
    },
    edit(p, { slide, path, value }) {
      need(p.deck?.slides[slide], 404, '找不到這一頁');
      editSlide(p.deck.slides[slide], path, value);
      recheck(p);
      pipeline.save(p);
    },
    move(p, { slide, by }) {
      const s = p.deck?.slides;
      need(s?.[slide] && (by === 1 || by === -1) && s[slide + by], 400, '不能再移了');
      [s[slide], s[slide + by]] = [s[slide + by], s[slide]];
      recheck(p);
      pipeline.save(p);
    },
    remove(p, { slide }) {
      need(p.deck?.slides[slide] && p.deck.slides.length > 1, 400, '至少要留一頁');
      p.deck.slides.splice(slide, 1);
      recheck(p);
      pipeline.save(p);
    },
  };

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const json = (data, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    };

    // 只服務這台電腦上的這個頁面，擋掉其他網站偷偷打進來的請求
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    need(host === 'localhost' || host === '127.0.0.1', 403, '只接受本機連線');
    if (req.method !== 'GET') {
      need(req.headers.origin === `http://${req.headers.host}`, 403, '來源不符');
      need(req.headers['content-type']?.startsWith('application/json'), 415, '只接受 JSON');
    }

    if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
      const name = FILES[url.pathname];
      res.writeHead(200, {
        'content-type': `${TYPES[extname(name)]}; charset=utf-8`, 'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
      });
      return res.end(readFileSync(join(ROOT, 'public', name)));
    }

    const [, api, kind, id, action] = url.pathname.split('/');
    need(api === 'api' && kind === 'projects', 404, '沒有這個頁面');

    if (!id && req.method === 'GET') {
      return json({
        quota: pipeline.quota.windows,
        projects: store.list().map(({ id, topic, createdAt, status, stage, plan }) => ({ id, topic, createdAt, status, stage, title: plan?.title })),
      });
    }
    if (!id && req.method === 'POST') {
      const body = await readJson(req);
      const topic = String(body.topic ?? '').trim();
      need(topic.length >= 2 && topic.length <= 2000, 400, '先說一句你想研究什麼');
      const { project } = pipeline.create({
        topic,
        mode: body.mode === 'auto' ? 'auto' : 'guided',
        preset: body.preset === 'economy' ? 'economy' : 'quality',
        slides: Math.min(20, Math.max(5, Math.round(Number(body.slides)) || 10)),
      });
      return json({ id: project.id }, 201);
    }

    const p = find(id);
    if (req.method === 'GET' && action === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`data: ${JSON.stringify(view(p))}\n\n`);
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id).add(res);
      return req.on('close', () => listeners.get(id)?.delete(res));
    }
    if (req.method === 'GET' && action === 'export') {
      need(p.deck, 409, '簡報還沒做好');
      const css = readFileSync(join(ROOT, 'public', 'deck.css'), 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-disposition': `attachment; filename="deck.html"; filename*=UTF-8''${encodeURIComponent(p.deck.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60))}.html`,
      });
      return res.end(exportHtml(p.deck, usableFindings(p), css));
    }
    if (req.method === 'DELETE' && !action) {
      store.remove(id);
      pipeline.stop(id);
      return json({ ok: true });
    }
    if (req.method === 'POST' && action === 'stop') {
      pipeline.stop(id);
      return json({ ok: true });
    }
    if (req.method === 'POST' && Object.hasOwn(actions, action ?? '')) {
      const body = await readJson(req);
      idle(p);
      actions[action](p, body);
      return json({ ok: true, checks: p.checks });
    }
    throw new HttpError(404, '沒有這個功能');
  }

  const server = createServer((req, res) => {
    route(req, res).catch((e) => {
      if (!e.status) console.error(e);
      if (res.headersSent) return res.end();
      res.writeHead(e.status ?? 500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.status ? e.message : '程式出錯了，詳情在終端機' }));
    });
  });
  return { server, store, pipeline };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4600;
  const { server, pipeline } = createApp({ dataDir: process.env.DATA_DIR || join(ROOT, 'data') });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `連接埠 ${port} 已被使用。換一個：PORT=4601 npm start` : e.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`研究助手已啟動：http://localhost:${port}`));
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      pipeline.stopAll();
      setTimeout(() => process.exit(0), 300);
    });
  }
}
