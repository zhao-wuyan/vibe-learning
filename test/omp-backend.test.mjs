import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  detectAvailableBackends,
  isLoopbackIp,
  ompCommand,
  resolveBackend,
} from '../platform.mjs';
import { extractUsage, lookupOmpContextWindow } from '../serve.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function firstLanIpv4() {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const e of entries || []) {
      if (e.family === 'IPv4' && !e.internal && !isLoopbackIp(e.address)) {
        return e.address;
      }
    }
  }
  return null;
}

function writeMockOmp(filePath, logFile, counterFile, { rejectGuard = false } = {}) {
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const counterFile = ${JSON.stringify(counterFile)};
const rejectGuard = ${JSON.stringify(Boolean(rejectGuard))};

if (args[0] === 'config' && args[1] === 'get' && args[2] === 'modelRoles') {
  let count = 0;
  try { count = Number(fs.readFileSync(counterFile, 'utf8')) || 0; } catch {}
  fs.writeFileSync(counterFile, String(count + 1));
  process.stdout.write(JSON.stringify({
    key: 'modelRoles',
    value: {
      default: 'anthropic/claude-opus-4-6:max',
      smol: 'anthropic/claude-haiku-4-5:low',
      slow: 'openai/gpt-5:high',
    },
  }));
  process.exit(0);
}

if (args[0] === 'models') {
  process.stdout.write(JSON.stringify({
    models: [
      { provider: 'anthropic', id: 'claude-opus-4-6', selector: 'anthropic/claude-opus-4-6', name: 'Claude Opus 4.6', reasoning: true, thinking: ['low', 'medium', 'high', 'max'], contextWindow: 200000 },
      { provider: 'openai', id: 'gpt-5', selector: 'openai/gpt-5', name: 'GPT-5', reasoning: true, thinking: ['low', 'medium', 'high'], contextWindow: 400000 },
    ],
  }));
  process.exit(0);
}

// -p --mode json
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
  const entry = {
    args,
    cwd: process.cwd(),
    stdinLen: stdin.length,
    isPrepare: stdin.includes('只输出一个 JSON 对象'),
    guardConfig: process.env.VIBE_LEARNING_GUARD_CONFIG ? JSON.parse(process.env.VIBE_LEARNING_GUARD_CONFIG) : null,
  };
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
  if (rejectGuard && args.includes('--trusted-extension')) {
    fs.writeSync(2, 'Error: --no-tools cannot be combined with --extension, -e, --hook, or --trusted-extension\\n');
    process.exit(1);
  }

  if (entry.isPrepare) {
    const out = JSON.stringify({
      title: 'Mock OMP 标题',
      scope: '测试开题',
      brief: '这是后台开题底稿',
      starters: ['起步问题 1'],
      sources: [{ url: 'https://example.com/doc', note: '示例文档' }],
    });
    process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: out } }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', content: [{ type: 'text', text: out }] }] }) + '\\n');
    process.exit(0);
  }

  // Simulate pre-tool preamble (should be reset by tool_execution_start), tool status, thinking + NDJSON answer deltas + usage
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '让我查一下…' } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'read', args: { path: 'https://example.com/guide' } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'read', result: { content: [{ type: 'text', text: '文档正文摘要' }] }, isError: false }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '先整理一下要点再回答。' } }) + '\\n');
  const line1 = JSON.stringify({ t: 'text', md: '你好，OMP 流式回答正常。' }) + '\\n';
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: line1.slice(0, 12) } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: line1.slice(12) } }) + '\\n');
  const usage = { input: 12000, cacheRead: 24000, cacheWrite: 0, output: 320, totalTokens: 36320 };
  process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', usage, content: [{ type: 'text', text: line1 }] } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', usage, content: [{ type: 'text', text: line1 }] }] }) + '\\n');
  process.exit(0);
});
`;
  fs.writeFileSync(filePath, code, 'utf8');
}

async function startTestServer({ home, port, host = '127.0.0.1', mockOmp, extraEnv = {} }) {
  const child = spawn(process.execPath, [path.join(REPO, 'serve.mjs'), 'run'], {
    cwd: REPO,
    windowsHide: true,
    env: {
      ...process.env,
      VIBE_LEARNING_HOME: home,
      VIBE_LEARNING_HOST: host,
      VIBE_LEARNING_PORT: String(port),
      VIBE_LEARNING_OMP: mockOmp,
      VIBE_LEARNING_BACKEND: '',
      VIBE_LEARNING_AUTO_EASYTIER: '0',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://${host}:${port}`;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    try {
      const r = await fetch(`${baseUrl}/__vl`, { signal: AbortSignal.timeout(500) });
      if (r.ok) return { child, baseUrl };
    } catch { /* waiting */ }
  }
  child.kill();
  throw new Error('Test server failed to start');
}

async function stopTestServer(baseUrl, child) {
  try {
    await fetch(`${baseUrl}/__vl/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: '{}',
      signal: AbortSignal.timeout(2000),
    });
  } catch { /* ignore */ }
  for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(50);
  if (child.exitCode === null) child.kill();
}

test('platform: ompCommand and resolveBackend prefer OMP in auto mode and fall back to Claude', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-plat-'));
  try {
    const fakeOmp = path.join(tmp, 'mock-omp.mjs');
    const fakeClaude = path.join(tmp, 'mock-claude.mjs');
    fs.writeFileSync(fakeOmp, 'console.log("omp");');
    fs.writeFileSync(fakeClaude, 'console.log("claude");');

    const cmd = ompCommand({ VIBE_LEARNING_OMP: fakeOmp, PATH: '' });
    assert.equal(cmd.file, process.execPath);
    assert.deepEqual(cmd.args, [fakeOmp]);

    const bothEnv = { VIBE_LEARNING_OMP: fakeOmp, VIBE_LEARNING_CLAUDE: fakeClaude, PATH: '' };
    assert.deepEqual(detectAvailableBackends(bothEnv), { omp: true, claude: true });
    assert.equal(resolveBackend('auto', bothEnv), 'omp');
    assert.equal(resolveBackend('claude', bothEnv), 'claude');

    const claudeOnlyEnv = { VIBE_LEARNING_OMP: path.join(tmp, 'missing-omp'), VIBE_LEARNING_CLAUDE: fakeClaude, PATH: '' };
    assert.equal(resolveBackend('auto', claudeOnlyEnv), 'claude');
    assert.throws(() => resolveBackend('omp', claudeOnlyEnv), /ENOENT|找不到/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('omp-backend: settings API, catalog caching, OMP NDJSON streaming, role/thinking, toolMode & prepareTopic parity', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-e2e-'));
  const home = path.join(tmp, 'data');
  const srcDir = path.join(tmp, 'workspace-src');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  const mockOmp = path.join(tmp, 'mock-omp.mjs');
  const logFile = path.join(tmp, 'omp-invocations.jsonl');
  const counterFile = path.join(tmp, 'catalog-count.txt');
  writeMockOmp(mockOmp, logFile, counterFile);

  const port = await freePort();
  const { child, baseUrl } = await startTestServer({ home, port, mockOmp });
  try {
    // 1. /_settings/ HTML renders with zero CDN links
    const htmlRes = await fetch(`${baseUrl}/_settings/`);
    assert.equal(htmlRes.status, 200);
    const settingsHtml = await htmlRes.text();
    assert.ok(settingsHtml.includes('OMP 模型与角色'));
    assert.equal(/https?:\/\/[^\s"'<>]+(?:cdn|unpkg|jsdelivr)/i.test(settingsHtml), false);

    // 2. GET /api/settings defaults
    const s1 = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(s1.activeBackend, 'omp');
    assert.equal(s1.isLoopback, true);
    assert.equal(s1.settings.backend, 'auto');
    assert.equal(s1.settings.omp.askModel, '@default');
    assert.equal(s1.settings.omp.prepareModel, '@smol');
    assert.equal(s1.settings.omp.thinking, 'inherit');
    assert.equal(s1.settings.toolMode, 'learn');
    assert.equal(s1.settings.showThinking, true);

    // 3. GET /api/omp/catalog caching + ?refresh=1 bypass
    const c1 = await (await fetch(`${baseUrl}/api/omp/catalog`)).json();
    assert.equal(c1.available, true);
    assert.equal(c1.roles.default, 'anthropic/claude-opus-4-6:max');
    assert.equal(c1.models.length, 2);
    await fetch(`${baseUrl}/api/omp/catalog`);
    assert.equal(fs.readFileSync(counterFile, 'utf8'), '1');
    await fetch(`${baseUrl}/api/omp/catalog?refresh=1`);
    assert.equal(fs.readFileSync(counterFile, 'utf8'), '2');

    // 4. POST /api/new with loopback sources + background prepareTopic using @smol and preserving sources
    const newRes = await fetch(`${baseUrl}/api/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ q: '讲讲这个项目', sources: [{ path: srcDir, note: '我的代码库' }] }),
    });
    assert.equal(newRes.status, 200);
    const { slug } = await newRes.json();
    assert.ok(slug);

    // Wait for prepareTopic to finish
    let topic;
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      topic = JSON.parse(fs.readFileSync(path.join(home, slug, 'topic.json'), 'utf8'));
      if (!topic.preparing) break;
    }
    assert.equal(topic.preparing, undefined);
    assert.equal(topic.title, 'Mock OMP 标题');
    assert.ok(topic.sources.some((s) => s.path === srcDir));
    assert.ok(topic.sources.some((s) => s.url === 'https://example.com/doc'));

    // 5. POST /<slug>/api/ask streaming with thinking='inherit' (preserves :max)
    const askRes = await fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ turns: [{ role: 'user', content: '你好' }] }),
    });
    assert.equal(askRes.status, 200);
    const askEvents = (await askRes.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(askEvents.some((e) => e.meta && e.meta.backend === 'omp' && e.meta.contextWindow === 200000));
    assert.ok(askEvents.some((e) => typeof e.thinking === 'number' && e.thinking > 0 && e.thinkingDelta === '先整理一下要点再回答。'));
    assert.ok(askEvents.some((e) => e.usage && e.usage.contextTokens === 36320 && e.usage.output === 320));
    assert.ok(askEvents.some((e) => e.status === '在看网页 example.com' && e.reset === true && e.tool?.name === 'read' && e.tool?.callId === 'tc-1' && e.tool?.input?.includes('https://example.com/guide')));
    assert.ok(askEvents.some((e) => e.toolEnd && e.toolEnd.callId === 'tc-1' && e.toolEnd.name === 'read' && e.toolEnd.isError === false && e.toolEnd.output === '文档正文摘要'));
    assert.ok(askEvents.some((e) => typeof e.delta === 'string' && e.delta.includes('OMP')));
    const doneEv = askEvents.find((e) => e.done === true);
    assert.ok(doneEv);
    assert.equal(doneEv.contextWindow, 200000);
    assert.equal(doneEv.usage?.contextTokens, 36320);
    assert.ok(doneEv.text.includes('你好，OMP 流式回答正常。'));
    assert.equal(doneEv.text.includes('让我查一下'), false);

    // 5b. GET /api/model returns active ask model, contextWindow and showThinking
    const modelInfo = await (await fetch(`${baseUrl}/api/model`)).json();
    assert.equal(modelInfo.backend, 'omp');
    assert.equal(modelInfo.contextWindow, 200000);
    assert.equal(modelInfo.contextWindowKnown, true);
    assert.equal(modelInfo.showThinking, true);

    // 6. PUT /api/settings: override thinking='high', toolMode='local', learner, readAnywhere=true; disallowed host ignored
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        backend: 'omp',
        toolMode: 'local',
        showThinking: false,
        readAnywhere: true,
        host: '0.0.0.0',
        trustedHosts: ['0.0.0.0/0'],
        omp: { askModel: '@default', prepareModel: '@smol', thinking: 'high' },
        learner: '后端工程师，偏爱原理图',
      }),
    });
    assert.equal(putRes.status, 200);
    const savedSettings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
    assert.equal(savedSettings.host, undefined);
    assert.equal(savedSettings.trustedHosts, undefined);
    assert.equal(savedSettings.readAnywhere, true);
    assert.equal(savedSettings.toolMode, 'local');
    assert.equal(savedSettings.showThinking, false);
    assert.equal(savedSettings.omp.thinking, 'high');
    const modelInfoOff = await (await fetch(`${baseUrl}/api/model`)).json();
    assert.equal(modelInfoOff.showThinking, false);
    const savedProfile = JSON.parse(fs.readFileSync(path.join(home, 'profile.json'), 'utf8'));
    assert.equal(savedProfile.learner, '后端工程师，偏爱原理图');

    // Ask again under toolMode='local' + thinking='high'
    const askLocal = await fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ turns: [{ role: 'user', content: '本地模式提问' }] }),
    });
    assert.equal(askLocal.status, 200);
    await askLocal.text();

    // New topic under toolMode='local': verify prepareTopic also honors local (allowWeb=false, allowWrite=false)
    const newLocalRes = await fetch(`${baseUrl}/api/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ q: '本地禁联网开题' }),
    });
    const { slug: localSlug } = await newLocalRes.json();
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      const t = JSON.parse(fs.readFileSync(path.join(home, localSlug, 'topic.json'), 'utf8'));
      if (!t.preparing) break;
    }

    // Switch to toolMode='none' and ask
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ toolMode: 'none' }),
    });
    const askNone = await fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ turns: [{ role: 'user', content: '纯问答' }] }),
    });
    assert.equal(askNone.status, 200);
    await askNone.text();

    // Inspect recorded mock-omp invocations
    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(logs.length, 5);

    // [0] First prepareTopic (@smol, learn -> research)
    assert.ok(logs[0].isPrepare);
    assert.equal(logs[0].args[logs[0].args.indexOf('--model') + 1], 'anthropic/claude-haiku-4-5:low');
    assert.equal(logs[0].args.includes('--thinking'), false);
    assert.equal(logs[0].args[logs[0].args.indexOf('--tools') + 1], 'read,grep,glob,web_search');
    assert.equal(logs[0].guardConfig.allowWrite, false);
    assert.equal(logs[0].guardConfig.allowWeb, true);

    // [1] First ask (@default, thinking='inherit', learn)
    assert.equal(logs[1].isPrepare, false);
    assert.ok(logs[1].args.includes('--no-tools'));
    assert.ok(logs[1].args.includes('--auto-approve'));
    assert.ok(logs[1].args.includes('--trusted-extension'));
    assert.ok(logs[1].args[logs[1].args.indexOf('--trusted-extension') + 1].endsWith('omp-guard.mjs'));
    assert.equal(logs[1].args[logs[1].args.indexOf('--model') + 1], 'anthropic/claude-opus-4-6:max');
    assert.equal(logs[1].args.includes('--thinking'), false);
    assert.equal(logs[1].args[logs[1].args.indexOf('--tools') + 1], 'read,grep,glob,web_search,write,edit');
    assert.equal(logs[1].guardConfig.allowWrite, true);
    assert.equal(logs[1].guardConfig.allowWeb, true);
    assert.equal(logs[1].guardConfig.readAnywhere, false);
    assert.ok(logs[1].stdinLen > 0);

    // [2] Second ask (toolMode='local', thinking='high' strips :max and passes --thinking high, readAnywhere=true)
    assert.equal(logs[2].args[logs[2].args.indexOf('--model') + 1], 'anthropic/claude-opus-4-6');
    assert.equal(logs[2].args[logs[2].args.indexOf('--thinking') + 1], 'high');
    assert.equal(logs[2].args[logs[2].args.indexOf('--tools') + 1], 'read,grep,glob');
    assert.equal(logs[2].guardConfig.allowWrite, false);
    assert.equal(logs[2].guardConfig.allowWeb, false);
    assert.equal(logs[2].guardConfig.readAnywhere, true);

    // [3] Second prepareTopic under toolMode='local'
    assert.equal(logs[3].isPrepare, true);
    assert.equal(logs[3].args[logs[3].args.indexOf('--tools') + 1], 'read,grep,glob');
    assert.equal(logs[3].guardConfig.allowWeb, false);
    assert.equal(logs[3].guardConfig.allowWrite, false);

    // [4] Third ask under toolMode='none'
    assert.equal(logs[4].args.includes('--no-tools'), true);
    assert.equal(logs[4].args.includes('--no-extensions'), true);
    assert.equal(logs[4].args.includes('--tools'), false);
    assert.equal(logs[4].guardConfig, null);
  } finally {
    await stopTestServer(baseUrl, child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('omp-backend: an omp that refuses --no-tools together with --trusted-extension is relaunched without the guard, and remembered', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-guard-'));
  const home = path.join(tmp, 'data');
  fs.mkdirSync(home, { recursive: true });
  const mockOmp = path.join(tmp, 'mock-omp.mjs');
  const logFile = path.join(tmp, 'omp-invocations.jsonl');
  writeMockOmp(mockOmp, logFile, path.join(tmp, 'catalog-count.txt'), { rejectGuard: true });

  const port = await freePort();
  const { child, baseUrl } = await startTestServer({ home, port, mockOmp });
  try {
    const newRes = await fetch(`${baseUrl}/api/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ q: '讲讲这个项目' }),
    });
    assert.equal(newRes.status, 200);
    const { slug } = await newRes.json();

    let topic;
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      topic = JSON.parse(fs.readFileSync(path.join(home, slug, 'topic.json'), 'utf8'));
      if (!topic.preparing) break;
    }
    assert.equal(topic.preparing, undefined);

    const askRes = await fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ turns: [{ role: 'user', content: '你好' }] }),
    });
    const doneEv = (await askRes.text()).trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.done === true);
    assert.ok(doneEv);
    assert.ok(doneEv.text.includes('你好，OMP 流式回答正常。'));

    const logs = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    // 开题：第一次带守卫被拒，去掉守卫重来；之后的提问不再白试
    assert.equal(logs.length, 3);
    assert.equal(logs[0].isPrepare, true);
    assert.ok(logs[0].args.includes('--trusted-extension'));
    assert.equal(logs[1].isPrepare, true);
    assert.equal(logs[1].args.includes('--trusted-extension'), false);
    assert.ok(logs[1].args.includes('--no-tools'));
    assert.equal(logs[1].args[logs[1].args.indexOf('--tools') + 1], 'read,grep,glob,web_search');
    assert.equal(logs[1].guardConfig, null);
    assert.equal(logs[2].isPrepare, false);
    assert.equal(logs[2].args.includes('--trusted-extension'), false);
    assert.equal(logs[2].args[logs[2].args.indexOf('--tools') + 1], 'read,grep,glob,web_search,write,edit');
    assert.equal(logs[2].guardConfig, null);
  } finally {
    await stopTestServer(baseUrl, child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('omp-backend: non-loopback peers get 403 loopback_only on readAnywhere mutation and POST /api/new sources, while model changes succeed', async (t) => {
  const lanIp = firstLanIpv4();
  if (!lanIp) {
    t.skip('No non-loopback IPv4 interface available in test environment');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-lan-'));
  const home = path.join(tmp, 'data');
  fs.mkdirSync(home, { recursive: true });
  const mockOmp = path.join(tmp, 'mock-omp.mjs');
  writeMockOmp(mockOmp, path.join(tmp, 'log.jsonl'), path.join(tmp, 'cnt.txt'));

  const port = await freePort(lanIp);
  const { child, baseUrl } = await startTestServer({
    home,
    port,
    host: lanIp,
    mockOmp,
    extraEnv: { VIBE_LEARNING_TRUSTED_HOSTS: lanIp },
  });
  try {
    // GET /api/settings reports isLoopback=false
    const info = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(info.isLoopback, false);

    // Non-sensitive model/role update succeeds even without readAnywhere (or with unchanged false)
    const okPut = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ omp: { askModel: '@slow', prepareModel: '@smol', thinking: 'inherit' } }),
    });
    assert.equal(okPut.status, 200);

    // Mutating readAnywhere from false -> true is blocked with 403 loopback_only
    const denyPut = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ readAnywhere: true }),
    });
    assert.equal(denyPut.status, 403);
    assert.equal((await denyPut.json()).error, 'loopback_only');

    // Injecting non-empty sources into POST /api/new is blocked with 403 loopback_only
    const denyNew = await fetch(`${baseUrl}/api/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ q: '读本机目录', sources: [{ path: tmp, note: 'hack' }] }),
    });
    assert.equal(denyNew.status, 403);
    assert.equal((await denyNew.json()).error, 'loopback_only');
  } finally {
    await stopTestServer(baseUrl, child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('usage & contextWindow helpers normalize OMP, Anthropic, OpenAI and Claude modelUsage shapes', () => {
  assert.deepEqual(extractUsage({ input: 1000, cacheRead: 25000, cacheWrite: 500, output: 420 }), {
    input: 1000,
    cacheRead: 25000,
    cacheWrite: 500,
    output: 420,
    contextTokens: 26920,
  });
  assert.deepEqual(extractUsage({ input_tokens: 800, cache_read_input_tokens: 12000, output_tokens: 300 }), {
    input: 800,
    cacheRead: 12000,
    cacheWrite: 0,
    output: 300,
    contextTokens: 13100,
  });
  assert.deepEqual(extractUsage({ prompt_tokens: 4000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 1000 } }), {
    input: 4000,
    cacheRead: 1000,
    cacheWrite: 0,
    output: 500,
    contextTokens: 5500,
  });
  assert.equal(extractUsage({}), null);

  const models = [
    { selector: 'magpie/cch-chat/glm-5.4', id: 'glm-5.4', contextWindow: 1000000 },
    { selector: 'anthropic/claude-opus-4-6', id: 'claude-opus-4-6', contextWindow: 200000 },
    { selector: 'zhipu/glm-5.3-flashx-legal', id: 'glm-5.3-flashx-legal', contextWindow: null },
  ];
  assert.equal(lookupOmpContextWindow('magpie/cch-chat/glm-5.4:max', models), 1000000);
  assert.equal(lookupOmpContextWindow('anthropic/claude-opus-4-6:high', models), 200000);
  assert.equal(lookupOmpContextWindow('zhipu/glm-5.3-flashx-legal:low', models), null);
});

test('omp-backend: POST /<slug>/api/cancel and client abort both terminate running OMP child process', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-cancel-'));
  const home = path.join(tmp, 'data');
  const slug = 'cancel-topic';
  fs.mkdirSync(path.join(home, slug, 'files'), { recursive: true });
  fs.writeFileSync(path.join(home, slug, 'topic.json'), JSON.stringify({
    schema: 2, slug, title: '停止测试', scope: '', learner: '测试', sources: [], brief: '', starters: [], createdAt: new Date().toISOString(),
  }));

  const pidFile = path.join(tmp, 'child-pid.txt');
  const mockOmp = path.join(tmp, 'mock-slow-omp.mjs');
  fs.writeFileSync(mockOmp, `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'config') { process.stdout.write(JSON.stringify({ value: { default: 'anthropic/claude-opus-4-6' } })); process.exit(0); }
if (args[0] === 'models') { process.stdout.write(JSON.stringify({ models: [{ selector: 'anthropic/claude-opus-4-6', id: 'claude-opus-4-6', contextWindow: 200000 }] })); process.exit(0); }
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '正在思考…' } }) + '\\n');
  setInterval(() => {}, 1000);
});
`, 'utf8');

  const isAlive = (pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  const waitPidFile = async () => {
    for (let i = 0; i < 60; i++) {
      if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        if (pid > 0) return pid;
      }
      await sleep(50);
    }
    throw new Error('mock omp did not write pid');
  };
  const waitDead = async (pid) => {
    for (let i = 0; i < 80; i++) {
      if (!isAlive(pid)) return true;
      await sleep(50);
    }
    return !isAlive(pid);
  };

  const port = await freePort();
  const { child, baseUrl } = await startTestServer({ home, port, mockOmp });
  try {
    // 1. 显式 POST /<slug>/api/cancel
    const askId = 'ask-cancel-1';
    const ctl1 = new AbortController();
    const ask1 = fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ askId, turns: [{ role: 'user', content: '测试停止' }] }),
      signal: ctl1.signal,
    });
    const pid1 = await waitPidFile();
    assert.equal(isAlive(pid1), true);
    const cancelRes = await fetch(`${baseUrl}/${slug}/api/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ askId }),
    });
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(await cancelRes.json(), { ok: true, stopped: 1 });
    ctl1.abort();
    await ask1.catch(() => {});
    assert.equal(await waitDead(pid1), true, `OMP process ${pid1} should be terminated by api/cancel`);

    // 2. 客户端直接中断连接（不调 api/cancel）
    fs.unlinkSync(pidFile);
    const ctl2 = new AbortController();
    const ask2 = fetch(`${baseUrl}/${slug}/api/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ askId: 'ask-abort-2', turns: [{ role: 'user', content: '测试断连' }] }),
      signal: ctl2.signal,
    });
    const pid2 = await waitPidFile();
    assert.equal(isAlive(pid2), true);
    ctl2.abort();
    await ask2.catch(() => {});
    assert.equal(await waitDead(pid2), true, `OMP process ${pid2} should be terminated on client abort`);
  } finally {
    await stopTestServer(baseUrl, child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
