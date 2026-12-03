// Vibe Learning 原生 OMP（oh-my-pi）插件入口：
//   - 斜杠命令：/vibe-learning [想学的内容 | --here | settings | stop | status]
//   - AI 工具：vibe_learning_open、vibe_learning_new（支持把当前 OMP 工作区带进项目 sources）
// 零第三方依赖，可被 OMP 直接加载，也可被 node:test 直接导入测试。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatHostForUrl, openBrowser } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVE_SCRIPT = path.join(HERE, 'serve.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseVibeCommandArgs(rawArgs = '') {
  const raw = String(rawArgs ?? '').trim();
  if (!raw) return { action: 'open' };
  const lower = raw.toLowerCase();
  if (lower === 'settings' || lower === 'config') return { action: 'settings' };
  if (lower === 'stop') return { action: 'stop' };
  if (lower === 'status') return { action: 'status' };

  const tokens = raw.split(/\s+/);
  let here = false;
  const rest = [];
  for (const tok of tokens) {
    if (tok === '--here') here = true;
    else rest.push(tok);
  }
  const topic = rest.join(' ').trim();
  return { action: 'new', here, topic };
}

export function buildBaseUrl(env = process.env) {
  const root = env.VIBE_LEARNING_HOME || env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
  const port = Number(env.VIBE_LEARNING_PORT || env.VISUAL_LEARNING_PORT) || 4178;
  let savedHost = '';
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
    if (typeof parsed?.host === 'string') savedHost = parsed.host.trim();
  } catch { /* 尚无设置 */ }
  const host = String(env.VIBE_LEARNING_HOST || savedHost || '127.0.0.1').trim() || '127.0.0.1';
  const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return {
    root,
    port,
    localHost,
    baseUrl: `http://${formatHostForUrl(localHost)}:${port}`,
  };
}

export async function getServerStatus({ baseUrl, fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl(`${baseUrl}/__vl`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && (j.app === 'vibe-learning' || j.app === 'visual-learning') ? j : null;
  } catch {
    return null;
  }
}

export async function ensureServerRunning({
  baseUrl,
  root,
  serveScript = SERVE_SCRIPT,
  execPath = process.execPath,
  env = process.env,
  fetchImpl = fetch,
  spawnImpl = spawn,
} = {}) {
  const existing = await getServerStatus({ baseUrl, fetchImpl });
  if (existing) return existing;

  const dataDir = root || path.join(os.homedir(), '.vibe-learning');
  const logFile = path.join(dataDir, 'server.log');
  fs.mkdirSync(dataDir, { recursive: true });
  const logFd = fs.openSync(logFile, 'a');
  try {
    const child = spawnImpl(execPath, [serveScript, 'run'], {
      detached: true,
      windowsHide: true,
      env,
      stdio: ['ignore', logFd, logFd],
    });
    if (typeof child?.unref === 'function') child.unref();
  } finally {
    fs.closeSync(logFd);
  }

  for (let i = 0; i < 50; i++) {
    await sleep(100);
    const st = await getServerStatus({ baseUrl, fetchImpl });
    if (st) return st;
  }
  throw new Error(`Vibe Learning 本机服务启动超时，请查看日志：${logFile}`);
}

export async function createTopicViaApi({
  baseUrl,
  q,
  cwd = '',
  includeWorkspace = false,
  fetchImpl = fetch,
} = {}) {
  const question = String(q || '').trim() || (cwd ? `帮我理清这个项目（${path.basename(cwd)}）的核心架构和运作方式` : '');
  if (!question) throw new Error('请写一句想学的内容。');
  const payload = { q: question };
  if (includeWorkspace && cwd) {
    payload.sources = [{ path: cwd, note: `当前 OMP 工作目录（${path.basename(cwd)}）` }];
  }
  const r = await fetchImpl(`${baseUrl}/api/new`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.slug) {
    throw new Error(data.message || data.error || `创建学习项目失败（HTTP ${r.status}）`);
  }
  return {
    slug: data.slug,
    question,
    url: `${baseUrl}/${encodeURIComponent(data.slug)}/?ask=${encodeURIComponent(question)}`,
  };
}

export async function stopServerViaApi({ baseUrl, fetchImpl = fetch } = {}) {
  const st = await getServerStatus({ baseUrl, fetchImpl });
  if (!st) return { stopped: false, message: 'Vibe Learning 服务未在运行。' };
  const r = await fetchImpl(`${baseUrl}/__vl/stop`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
    },
    body: '{}',
    signal: AbortSignal.timeout(2500),
  });
  if (!r.ok) throw new Error(`关闭服务失败（HTTP ${r.status}）`);
  return { stopped: true, message: 'Vibe Learning 服务已关闭。' };
}

function notify(ctx, message, level = 'info') {
  if (ctx?.ui && typeof ctx.ui.notify === 'function') ctx.ui.notify(message, level);
}

export default function vibeLearningExtension(pi) {
  if (!pi) return;

  if (typeof pi.registerCommand === 'function') {
    pi.registerCommand('vibe-learning', {
      description: '打开 Vibe Learning 学习页：/vibe-learning [想学的内容 | --here | settings | stop | status]',
      getArgumentCompletions: (prefix = '') => ['settings', 'status', 'stop', '--here']
        .filter((v) => v.startsWith(prefix))
        .map((v) => ({ value: v, label: v })),
      handler: async (args, ctx) => {
        const parsed = parseVibeCommandArgs(args);
        const { root, localHost, baseUrl } = buildBaseUrl(process.env);
        try {
          if (parsed.action === 'status') {
            const st = await getServerStatus({ baseUrl });
            notify(ctx, st ? `Vibe Learning 运行中：${baseUrl}/（PID ${st.pid}）` : `Vibe Learning 未运行（默认地址 ${baseUrl}/）`, 'info');
            return;
          }
          if (parsed.action === 'stop') {
            const res = await stopServerViaApi({ baseUrl });
            notify(ctx, res.message, 'info');
            return;
          }
          await ensureServerRunning({ baseUrl, root });
          if (parsed.action === 'settings') {
            const url = `${baseUrl}/_settings/`;
            openBrowser(url, [localHost]);
            notify(ctx, `已打开 Vibe Learning 设置页：${url}`, 'info');
            return;
          }
          if (parsed.action === 'open') {
            const url = `${baseUrl}/`;
            openBrowser(url, [localHost]);
            notify(ctx, `已打开 Vibe Learning：${url}`, 'info');
            return;
          }
          const cwd = ctx?.cwd || process.cwd();
          const created = await createTopicViaApi({
            baseUrl,
            q: parsed.topic,
            cwd,
            includeWorkspace: parsed.here,
          });
          openBrowser(created.url, [localHost]);
          notify(ctx, `已创建并打开学习页：${created.url}`, 'info');
        } catch (e) {
          notify(ctx, `Vibe Learning 执行失败：${e?.message || e}`, 'error');
        }
      },
    });
  }

  if (typeof pi.registerTool === 'function') {
    pi.registerTool({
      name: 'vibe_learning_open',
      label: '打开 Vibe Learning',
      description: '启动本机 Vibe Learning 服务并在浏览器打开首页、设置页（/_settings/）或指定学习项目页。',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            enum: ['home', 'settings', 'topic'],
            description: '要打开的页面类型：home（首页）、settings（设置页）、topic（指定项目，需配合 slug）。',
          },
          slug: {
            type: 'string',
            description: '当 target 为 topic 时的学习项目 slug。',
          },
        },
        additionalProperties: false,
      },
      execute: async (_toolCallId, params = {}, _signal, _onUpdate, _ctx) => {
        const { root, localHost, baseUrl } = buildBaseUrl(process.env);
        await ensureServerRunning({ baseUrl, root });
        const target = params?.target || 'home';
        let url = `${baseUrl}/`;
        if (target === 'settings') url = `${baseUrl}/_settings/`;
        else if (target === 'topic' && params?.slug) url = `${baseUrl}/${encodeURIComponent(String(params.slug))}/`;
        openBrowser(url, [localHost]);
        return {
          content: [{ type: 'text', text: `已在浏览器打开 Vibe Learning：${url}` }],
          details: { url, target },
        };
      },
    });

    pi.registerTool({
      name: 'vibe_learning_new',
      label: '新建 Vibe Learning 课题',
      description: '在 Vibe Learning 里为用户想学的问题创建一个新课题并在浏览器打开；若需结合当前代码仓库画图讲解，可将 includeWorkspace 设为 true。',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '用户想学的内容或第一个问题。',
          },
          includeWorkspace: {
            type: 'boolean',
            description: '是否把当前 OMP 工作区目录自动加入该课题的 sources，便于网页 AI 直接读取当前项目代码画图讲解。',
          },
        },
        required: ['question'],
        additionalProperties: false,
      },
      execute: async (_toolCallId, params = {}, _signal, _onUpdate, ctx) => {
        const { root, localHost, baseUrl } = buildBaseUrl(process.env);
        await ensureServerRunning({ baseUrl, root });
        const cwd = ctx?.cwd || process.cwd();
        const created = await createTopicViaApi({
          baseUrl,
          q: params?.question,
          cwd,
          includeWorkspace: Boolean(params?.includeWorkspace),
        });
        openBrowser(created.url, [localHost]);
        return {
          content: [{ type: 'text', text: `已创建学习项目并在浏览器打开：${created.url}` }],
          details: created,
        };
      },
    });
  }
}
