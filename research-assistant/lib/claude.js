// 呼叫本機已登入的 Claude Code（claude -p），用的是你的月費額度。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const TIMEOUT_MS = 15 * 60 * 1000;

function childEnv() {
  const env = { ...process.env };
  // 有設 API 金鑰時 claude 會改走 API 計費；預設拿掉，確保走月費。
  if (process.env.USE_API_KEY !== '1') delete env.ANTHROPIC_API_KEY;
  return env;
}

const resultText = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? []).map((c) => c.text ?? '').join('\n');

/** 把 stream-json 事件收成：最後輸出、搜尋看過的網址、真的開過的頁面內容、額度。 */
export function createCollector(onActivity = () => {}) {
  const calls = new Map();
  const out = { data: null, error: null, cost: 0, searchText: '', pages: [], quota: null };

  return {
    out,
    push(ev) {
      if (ev.type === 'assistant') {
        for (const c of ev.message?.content ?? []) {
          if (c.type !== 'tool_use') continue;
          calls.set(c.id, c);
          if (c.name === 'WebSearch') onActivity(`搜尋：${c.input?.query ?? ''}`);
          if (c.name === 'WebFetch') onActivity(`打開：${c.input?.url ?? ''}`);
        }
      } else if (ev.type === 'user') {
        const content = Array.isArray(ev.message?.content) ? ev.message.content : [];
        for (const c of content) {
          if (c.type !== 'tool_result') continue;
          const call = calls.get(c.tool_use_id);
          const text = resultText(c.content);
          if (call?.name === 'WebSearch') out.searchText += `\n${text}`;
          if (call?.name === 'WebFetch') {
            const ok = !c.is_error && !/^REDIRECT DETECTED/i.test(text.trim());
            if (ok) out.pages.push({ url: call.input.url, text });
            else {
              // 轉址不算開過，但新網址是真的看到過
              out.searchText += `\n${call.input?.url ?? ''}\n${text}`;
              onActivity(`打不開：${call.input?.url ?? ''}`);
            }
          }
        }
      } else if (ev.type === 'rate_limit_event') {
        const windows = ev.rate_limit_info?.unifiedWindows;
        if (windows) {
          out.quota = Object.entries(windows).map(([name, w]) => ({
            name, used: w.utilization, resetsAt: w.resetsAt,
          }));
        }
      } else if (ev.type === 'result') {
        out.cost = ev.total_cost_usd ?? 0;
        if (ev.is_error || ev.structured_output === undefined) {
          out.error = ev.result || ev.errors?.join('；') || `Claude 沒有交出結果（${ev.subtype}）`;
        } else {
          out.data = ev.structured_output;
        }
      }
    },
  };
}

export function runClaude({ prompt, system, schema, model, effort = 'medium', web = false, onActivity, signal }) {
  const tools = web ? 'WebSearch,WebFetch' : '';
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--model', model, '--effort', effort,
    '--system-prompt', system,
    '--json-schema', JSON.stringify(schema),
    // 只給上網查資料的工具：網頁內容就算夾帶指令，也碰不到你的檔案。
    '--tools', tools,
    ...(web ? ['--allowedTools', tools] : []),
    '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
  ];

  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已停止'));
    const cwd = mkdtempSync(join(tmpdir(), 'research-assistant-'));
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const collector = createCollector(onActivity);
    let stderr = '';
    let stopReason = null;
    const stop = (why) => { stopReason = why; child.kill('SIGTERM'); };
    const onAbort = () => stop('已停止');
    const timer = setTimeout(() => stop('這一步超過 15 分鐘，先停下來了'), TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      rmSync(cwd, { recursive: true, force: true });
    };

    child.on('error', (e) => {
      cleanup();
      reject(new Error(e.code === 'ENOENT' ? '找不到 claude 指令。請先安裝 Claude Code 並執行一次 claude 登入。' : e.message));
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.stdin.on('error', () => {}); // 子行程提早結束時會 EPIPE，錯誤由 close 回報
    child.stdin.end(prompt);

    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      try { collector.push(JSON.parse(line)); } catch { /* 非 JSON 的雜訊行 */ }
    });
    const drained = new Promise((r) => lines.on('close', r));
    child.on('close', async (code) => {
      await drained;
      cleanup();
      const { out } = collector;
      if (stopReason) return reject(new Error(stopReason));
      if (out.data) return resolve(out);
      reject(new Error(out.error || stderr.trim() || `claude 結束代碼 ${code}`));
    });
  });
}
