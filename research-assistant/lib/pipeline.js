import { randomUUID } from 'node:crypto';
import { checkDeck, gradeFinding } from './checks.js';
import { prompts, usableFindings } from './prompts.js';
import { schemas } from './schemas.js';

export const STAGES = ['clarify', 'plan', 'research', 'deck', 'review', 'pitch'];
const PARALLEL = 3;

const PRESETS = {
  quality: { research: ['sonnet', 'medium'], default: ['opus', 'medium'] },
  economy: { research: ['sonnet', 'low'], default: ['sonnet', 'medium'] },
};

export function recheck(p) {
  const context = [p.topic, ...Object.values(p.answers ?? {})].join('\n');
  p.checks = p.deck ? checkDeck(p.deck.slides, usableFindings(p), context) : [];
}

export function createPipeline({ store, run, notify = () => {} }) {
  const active = new Map();
  const quota = { windows: store.list().find((p) => p.quota)?.quota ?? null };

  const save = (p) => { store.save(p); notify(p); };
  const log = (p, text) => {
    p.log = [...p.log.slice(-79), { at: new Date().toISOString(), text }];
    notify(p);
  };

  async function ask(p, stage, signal, request, extra = {}) {
    const preset = PRESETS[p.options.preset];
    const [model, effort] = preset[stage] ?? preset.default;
    const out = await run({
      ...request, schema: schemas[stage], model, effort, signal,
      onActivity: (text) => log(p, text), ...extra,
    });
    p.cost += out.cost;
    if (out.quota) p.quota = quota.windows = out.quota;
    return out;
  }

  const steps = {
    async clarify(p, signal) {
      p.clarify = (await ask(p, 'clarify', signal, prompts.clarify(p))).data;
    },

    async plan(p, signal) {
      const { data } = await ask(p, 'plan', signal, prompts.plan(p));
      p.plan = { ...data, questions: data.questions.map((q, i) => ({ ...q, id: `Q${i + 1}` })) };
    },

    async research(p, signal) {
      p.research ??= {};
      const queue = p.plan.questions.filter((q) => !p.research[q.id]);
      const failures = [];
      const worker = async () => {
        for (let q; !signal.aborted && (q = queue.shift());) {
          try {
            log(p, `開始查 ${q.id}：${q.question}`);
            const out = await ask(p, 'research', signal, prompts.research(p, q), { web: true });
            p.research[q.id] = {
              ...out.data,
              findings: out.data.findings.map((f, i) => ({ ...f, id: `${q.id}-${i + 1}`, grade: gradeFinding(f, out) })),
            };
            save(p);
          } catch (e) { failures.push(`${q.id}：${e.message}`); }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (signal.aborted) throw new Error('已停止');
      if (failures.length) throw new Error(`有 ${failures.length} 題沒查完（查好的已保留）。${failures.join('；')}`);
      if (!usableFindings(p).length) throw new Error('沒有查到任何有出處的資料，換個問法再試。');
    },

    async deck(p, signal) {
      const { data } = await ask(p, 'deck', signal, prompts.deck(p));
      if (!data.slides.length) throw new Error('簡報是空的，請再試一次。');
      p.deck = data;
      recheck(p);
    },

    async review(p, signal) {
      log(p, '請沒看過題目的 Claude 審稿');
      const { data } = await ask(p, 'review', signal, prompts.review(p));
      const problems = [
        ...p.checks.map((c) => `第 ${c.slide + 1} 頁：${c.message}`),
        ...data.issues.map((i) => `第 ${i.slide} 頁（審稿意見）：${i.problem} 建議：${i.suggestion}`),
      ];
      let revised = [];
      if (problems.length) {
        log(p, `修改 ${problems.length} 個問題`);
        const changes = (await ask(p, 'revise', signal, prompts.revise(p, problems))).data.changes
          .filter((c) => p.deck.slides[c.slide - 1]);
        for (const c of changes) p.deck.slides[c.slide - 1] = c.content;
        revised = [...new Set(changes.map((c) => c.slide))].sort((a, b) => a - b);
      }
      p.review = { ...data, revised };
      recheck(p);
    },

    async pitch(p, signal) {
      p.pitch = (await ask(p, 'pitch', signal, prompts.pitch(p))).data;
    },
  };

  // 半自動時，做完這兩步會停下來等你確認
  const pausesAfter = (p, stage) => p.options.mode === 'guided' && (stage === 'clarify' || stage === 'plan');

  async function advance(p, from) {
    const controller = new AbortController();
    active.set(p.id, controller);
    try {
      for (const stage of STAGES.slice(STAGES.indexOf(from))) {
        Object.assign(p, { stage, status: 'running', error: null });
        save(p);
        await steps[stage](p, controller.signal);
        if (pausesAfter(p, stage)) {
          p.status = 'waiting';
          return;
        }
      }
      p.status = 'done';
    } catch (e) {
      Object.assign(p, { status: 'error', error: e.message });
    } finally {
      active.delete(p.id);
      if (store.get(p.id)) save(p);
    }
  }

  const isRunning = (id) => active.has(id);

  return {
    quota, isRunning, save,

    create({ topic, mode, preset, slides }) {
      const p = {
        id: randomUUID(), createdAt: new Date().toISOString(), topic,
        options: { mode, preset, slides },
        stage: 'clarify', status: 'running', error: null, cost: 0, log: [], checks: [],
      };
      const finished = advance(p, mode === 'guided' ? 'clarify' : 'plan');
      return { project: p, finished };
    },

    /** 從某一步重做：這一步和之後的結果都清掉。 */
    redo(p, stage) {
      for (const s of STAGES.slice(STAGES.indexOf(stage))) delete p[s];
      if (stage === 'clarify') delete p.answers;
      recheck(p);
      return advance(p, stage);
    },

    /** 出錯或停止後接著做，已完成的小題不重查。 */
    resume: (p) => advance(p, p.stage),

    answer(p, answers) {
      p.answers = answers;
      return advance(p, 'plan');
    },

    choose(p, ids) {
      p.plan.questions = p.plan.questions.filter((q) => ids.includes(q.id));
      return advance(p, 'research');
    },

    stop: (id) => active.get(id)?.abort(),
    stopAll: () => { for (const c of active.values()) c.abort(); },
  };
}
