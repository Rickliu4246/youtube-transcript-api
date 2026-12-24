import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function createStore(dir) {
  mkdirSync(dir, { recursive: true });
  const projects = new Map();
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    try {
      const p = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      // 上次關掉時還在跑的，標成停止，可以從原地繼續
      if (p.status === 'running') Object.assign(p, { status: 'error', error: '程式中途關閉，按「繼續」從這一步接著做。' });
      projects.set(p.id, p);
    } catch (e) { console.warn(`略過讀不了的檔案 ${name}：${e.message}`); }
  }
  const file = (id) => join(dir, `${id}.json`);
  return {
    get: (id) => projects.get(id),
    list: () => [...projects.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    save(p) {
      projects.set(p.id, p);
      writeFileSync(`${file(p.id)}.tmp`, JSON.stringify(p, null, 1));
      renameSync(`${file(p.id)}.tmp`, file(p.id));
    },
    remove(id) {
      projects.delete(id);
      rmSync(file(id), { force: true });
    },
  };
}
