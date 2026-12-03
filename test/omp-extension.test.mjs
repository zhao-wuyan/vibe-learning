import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vibeLearningExtension, {
  buildBaseUrl,
  createTopicViaApi,
  ensureServerRunning,
  isJsRuntimeExecutable,
  isOmpExecutable,
  parseVibeCommandArgs,
  resolveNodeRuntime,
  stopServerViaApi,
} from '../omp-extension.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);

test('omp-extension: package.json declares native omp.extensions manifest and runtime files allowlist', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.omp?.extensions));
  assert.ok(pkg.omp.extensions.includes('./omp-extension.mjs'));
  assert.ok(Array.isArray(pkg.files));
  for (const required of ['omp-extension.mjs', 'omp-guard.mjs', 'serve.mjs', 'render.mjs', 'platform.mjs', 'settings.html', 'home.html', 'template.html', 'vendor']) {
    assert.ok(pkg.files.includes(required), `package.json files missing ${required}`);
  }
});

test('omp-extension: parseVibeCommandArgs handles open, settings, stop, status, topic, and --here', () => {
  assert.deepEqual(parseVibeCommandArgs(''), { action: 'open' });
  assert.deepEqual(parseVibeCommandArgs('   '), { action: 'open' });
  assert.deepEqual(parseVibeCommandArgs('settings'), { action: 'settings' });
  assert.deepEqual(parseVibeCommandArgs('SETTINGS'), { action: 'settings' });
  assert.deepEqual(parseVibeCommandArgs('stop'), { action: 'stop' });
  assert.deepEqual(parseVibeCommandArgs('status'), { action: 'status' });
  assert.deepEqual(parseVibeCommandArgs('TCP 三次握手'), { action: 'new', here: false, topic: 'TCP 三次握手' });
  assert.deepEqual(parseVibeCommandArgs('--here'), { action: 'new', here: true, topic: '' });
  assert.deepEqual(parseVibeCommandArgs('--here 学一下架构'), { action: 'new', here: true, topic: '学一下架构' });
  assert.deepEqual(parseVibeCommandArgs('学一下架构 --here'), { action: 'new', here: true, topic: '学一下架构' });
});

test('omp-extension: registers /vibe-learning command and vibe_learning_open / vibe_learning_new tools', () => {
  const commands = new Map();
  const tools = new Map();
  const mockPi = {
    registerCommand: (name, def) => commands.set(name, def),
    registerTool: (def) => tools.set(def.name, def),
  };
  vibeLearningExtension(mockPi);

  assert.ok(commands.has('vibe-learning'));
  assert.equal(typeof commands.get('vibe-learning').handler, 'function');
  assert.ok(tools.has('vibe_learning_open'));
  assert.ok(tools.has('vibe_learning_new'));

  const newTool = tools.get('vibe_learning_new');
  assert.equal(newTool.parameters.type, 'object');
  assert.deepEqual(newTool.parameters.required, ['question']);
  assert.equal(newTool.parameters.properties.includeWorkspace.type, 'boolean');
});

test('omp-extension: createTopicViaApi sends Origin header and workspace sources when includeWorkspace=true', async () => {
  const requests = [];
  const mockFetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ slug: 'demo-topic' }),
    };
  };

  const r1 = await createTopicViaApi({
    baseUrl: 'http://127.0.0.1:4178',
    q: '帮我讲讲路由',
    cwd: 'C:\\demo\\repo',
    includeWorkspace: true,
    fetchImpl: mockFetch,
  });
  assert.equal(r1.slug, 'demo-topic');
  assert.equal(requests[0].url, 'http://127.0.0.1:4178/api/new');
  assert.equal(requests[0].init.headers.Origin, 'http://127.0.0.1:4178');
  assert.equal(requests[0].body.q, '帮我讲讲路由');
  assert.equal(requests[0].body.sources.length, 1);
  assert.equal(requests[0].body.sources[0].path, 'C:\\demo\\repo');

  const r2 = await createTopicViaApi({
    baseUrl: 'http://127.0.0.1:4178',
    q: '',
    cwd: 'C:\\demo\\repo',
    includeWorkspace: true,
    fetchImpl: mockFetch,
  });
  assert.ok(r2.question.includes('repo'));
  assert.equal(requests[1].body.sources[0].path, 'C:\\demo\\repo');

  const r3 = await createTopicViaApi({
    baseUrl: 'http://127.0.0.1:4178',
    q: '什么是梯度下降',
    cwd: 'C:\\demo\\repo',
    includeWorkspace: false,
    fetchImpl: mockFetch,
  });
  assert.equal(r3.slug, 'demo-topic');
  assert.equal(requests[2].body.sources, undefined);
});

test('omp-extension: buildBaseUrl and stopServerViaApi handle env overrides and graceful stop', async () => {
  const { baseUrl, localHost, port } = buildBaseUrl({
    VIBE_LEARNING_HOST: '0.0.0.0',
    VIBE_LEARNING_PORT: '4199',
  });
  assert.equal(port, 4199);
  assert.equal(localHost, '127.0.0.1');
  assert.equal(baseUrl, 'http://127.0.0.1:4199');

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init?.method || 'GET', headers: init?.headers || {} });
    if (url.endsWith('/__vl')) return { ok: true, json: async () => ({ app: 'vibe-learning', pid: 123 }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const stopped = await stopServerViaApi({ baseUrl, fetchImpl: mockFetch });
  assert.equal(stopped.stopped, true);
  assert.equal(calls[1].url, 'http://127.0.0.1:4199/__vl/stop');
  assert.equal(calls[1].headers.Origin, baseUrl);
});

test('omp-extension: resolveNodeRuntime never spawns omp.exe as JS runtime and forwards VIBE_LEARNING_OMP', async () => {
  assert.equal(isJsRuntimeExecutable('C:\\tools\\omp.exe'), false);
  assert.equal(isJsRuntimeExecutable('/usr/local/bin/omp'), false);
  assert.equal(isJsRuntimeExecutable('C:\\tools\\node.exe'), true);
  assert.equal(isJsRuntimeExecutable('/usr/local/bin/bun'), true);
  assert.equal(isOmpExecutable('C:\\tools\\omp.exe'), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-rt-'));
  try {
    const fakeOmp = path.join(tmp, 'omp.exe');
    const fakeNode = path.join(tmp, process.platform === 'win32' ? 'node.exe' : 'node');
    fs.writeFileSync(fakeOmp, '');
    fs.writeFileSync(fakeNode, '');

    const resolved = resolveNodeRuntime({
      env: { PATH: tmp },
      root: path.join(tmp, 'data'),
      execPath: fakeOmp,
    });
    assert.equal(resolved, fakeNode);

    let spawned = null;
    let poll = 0;
    const st = await ensureServerRunning({
      baseUrl: 'http://127.0.0.1:4198',
      root: path.join(tmp, 'data'),
      hostExecPath: fakeOmp,
      env: { PATH: tmp },
      fetchImpl: async () => {
        poll++;
        if (poll === 1) throw new Error('not up yet');
        return { ok: true, json: async () => ({ app: 'vibe-learning', pid: 456 }) };
      },
      spawnImpl: (file, args, opts) => {
        spawned = { file, args, opts };
        return { unref() {} };
      },
    });
    assert.equal(st.pid, 456);
    assert.equal(spawned.file, fakeNode);
    assert.equal(spawned.opts.env.VIBE_LEARNING_OMP, fakeOmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
