// Vibe Learning 原生 OMP（oh-my-pi）插件入口：
//   - 斜杠命令：/vibe-learning [想学的内容 | --here | settings | stop | status]
//   - AI 工具：vibe_learning_open、vibe_learning_new（支持把当前 OMP 工作区带进项目 sources）
// 零第三方依赖，可被 OMP 直接加载，也可被 node:test 直接导入测试。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatHostForUrl, openBrowser } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVE_SCRIPT = path.join(HERE, 'serve.mjs');
const IS_WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isFile(p) {
  try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; }
}

function pathEntries(env) {
  const key = IS_WIN ? Object.keys(env).find((k) => k.toLowerCase() === 'path') : 'PATH';
  const raw = key ? env[key] : '';
  return String(raw || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
}

// OMP 通常是 Bun 单文件编译出来的 omp / omp.exe，此时 process.execPath 指向 omp 而不是 node。
// 只有当可执行文件名本身是 node / bun 时，才能直接用来执行 serve.mjs。
export function isJsRuntimeExecutable(execPath) {
  const base = path.basename(String(execPath || '')).toLowerCase();
  return base === 'node' || base === 'node.exe' || base === 'bun' || base === 'bun.exe';
}

export function isOmpExecutable(execPath) {
  const base = path.basename(String(execPath || '')).toLowerCase();
  return base === 'omp' || base === 'omp.exe';
}

export function resolveNodeRuntime({ env = process.env, root, execPath = process.execPath } = {}) {
  const override = env.VIBE_LEARNING_NODE;
  if (override) {
    if (isFile(override)) return override;
    throw new Error(`VIBE_LEARNING_NODE 指向的文件不存在：${override}`);
  }
  if (isJsRuntimeExecutable(execPath) && isFile(execPath)) return execPath;

  const dataDir = root || env.VIBE_LEARNING_HOME || env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
  const dirs = pathEntries(env);
  const candidates = IS_WIN
    ? [
        path.join(dataDir, '_node', 'node.exe'),
        ...dirs.map((d) => path.join(d, 'node.exe')),
        env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'mise', 'shims', 'node.exe') : '',
        env.ProgramFiles ? path.join(env.ProgramFiles, 'nodejs', 'node.exe') : '',
        env['ProgramFiles(x86)'] ? path.join(env['ProgramFiles(x86)'], 'nodejs', 'node.exe') : '',
        ...dirs.map((d) => path.join(d, 'bun.exe')),
        path.join(os.homedir(), '.bun', 'bin', 'bun.exe'),
      ].filter(Boolean)
    : [
        path.join(dataDir, '_node', 'bin', 'node'),
        ...dirs.map((d) => path.join(d, 'node')),
        path.join(os.homedir(), '.local', 'share', 'mise', 'shims', 'node'),
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
        '/usr/bin/node',
        ...dirs.map((d) => path.join(d, 'bun')),
        path.join(os.homedir(), '.bun', 'bin', 'bun'),
      ].filter(Boolean);

  const seen = new Set();
  for (const file of candidates) {
    const norm = IS_WIN ? file.toLowerCase() : file;
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (isFile(file)) return file;
  }
  throw new Error('找不到 Node.js 运行时（node 命令）。请安装 Node.js 18+，或设置环境变量 VIBE_LEARNING_NODE 指向 node 可执行文件。');
}

// 本机 HTTP 直连：使用 node:http 绕开系统 HTTP_PROXY / ALL_PROXY，避免 127.0.0.1 被代理拦截。
export function localHttpFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { reject(e); return; }
    const bodyStr = init.body === undefined || init.body === null ? '' : String(init.body);
    const headers = { ...(init.headers || {}) };
    if (bodyStr && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port || 80,
      path: parsed.pathname + parsed.search,
      method: init.method || 'GET',
      headers,
      timeout: 5000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const status = res.statusCode || 0;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          text: async () => text,
          json: async () => JSON.parse(text),
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (init.signal) {
      if (init.signal.aborted) { req.destroy(new Error('aborted')); return; }
      init.signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
    }
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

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

export async function getServerStatus({ baseUrl, fetchImpl = localHttpFetch } = {}) {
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
  execPath,
  hostExecPath = process.execPath,
  env = process.env,
  fetchImpl = localHttpFetch,
  spawnImpl = spawn,
} = {}) {
  const existing = await getServerStatus({ baseUrl, fetchImpl });
  if (existing) return existing;

  const runtime = execPath || resolveNodeRuntime({ env, root, execPath: hostExecPath });
  const childEnv = { ...env };
  // 如果当前宿主本身是 omp / omp.exe 且未显式指定 VIBE_LEARNING_OMP，自动透传当前 omp 路径给后台服务
  if (!childEnv.VIBE_LEARNING_OMP && isOmpExecutable(hostExecPath) && isFile(hostExecPath)) {
    childEnv.VIBE_LEARNING_OMP = hostExecPath;
  }

  const dataDir = root || path.join(os.homedir(), '.vibe-learning');
  const logFile = path.join(dataDir, 'server.log');
  fs.mkdirSync(dataDir, { recursive: true });
  const logFd = fs.openSync(logFile, 'a');
  try {
    const child = spawnImpl(runtime, [serveScript, 'run'], {
      detached: true,
      windowsHide: true,
      env: childEnv,
      stdio: ['ignore', logFd, logFd],
    });
    if (typeof child?.unref === 'function') child.unref();
  } finally {
    fs.closeSync(logFd);
  }

  for (let i = 0; i < 60; i++) {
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
  fetchImpl = localHttpFetch,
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

export async function stopServerViaApi({ baseUrl, fetchImpl = localHttpFetch } = {}) {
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
