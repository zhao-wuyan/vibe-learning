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

function writeMockOmp(filePath, logFile, counterFile) {
  const code = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const counterFile = ${JSON.stringify(counterFile)};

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

  // Simulate pre-tool preamble (should be reset by tool_execution_start), tool status, then NDJSON answer deltas
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '让我查一下…' } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'read', args: { path: 'https://example.com/guide' } }) + '\\n');
  const line1 = JSON.stringify({ t: 'text', md: '你好，OMP 流式回答正常。' }) + '\\n';
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: line1.slice(0, 12) } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: line1.slice(12) } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: line1 }] } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', content: [{ type: 'text', text: line1 }] }] }) + '\\n');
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
    assert.ok(askEvents.some((e) => e.status === '在看网页 example.com' && e.reset === true));
    assert.ok(askEvents.some((e) => typeof e.delta === 'string' && e.delta.includes('OMP')));
    const doneEv = askEvents.find((e) => e.done === true);
    assert.ok(doneEv);
    assert.ok(doneEv.text.includes('你好，OMP 流式回答正常。'));
    assert.equal(doneEv.text.includes('让我查一下'), false);

    // 6. PUT /api/settings: override thinking='high', toolMode='local', learner, readAnywhere=true; disallowed host ignored
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        backend: 'omp',
        toolMode: 'local',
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
    assert.equal(savedSettings.omp.thinking, 'high');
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
