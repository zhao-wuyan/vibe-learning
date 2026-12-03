// 跨平台单元测试 + Windows 完整生命周期集成测试（使用本地替身，不消耗模型额度，全部在系统临时目录里跑）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  claudeCommand,
  claudeEnvironment,
  claudeIsolationArgs,
  findBrowser,
  openBrowser,
  powershellExe,
} from '../platform.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 服务重启后不复用上一个进程留下的 HTTP keep-alive 连接
const request = (url, options = {}) => fetch(url, { ...options, headers: { Connection: 'close', ...options.headers } });

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Windows 句柄释放稍慢 */ }
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

test('platform: claudeEnvironment 仅按白名单继承用户配置，且当前进程环境变量优先', () => {
  const tmp = makeTempDir('vl-env-');
  try {
    fs.writeFileSync(
      path.join(tmp, 'settings.json'),
      '\ufeff' + JSON.stringify({
        env: {
          ANTHROPIC_AUTH_TOKEN: 'from-settings',
          ANTHROPIC_BASE_URL: 'https://example.invalid',
          HTTPS_PROXY: 'http://127.0.0.1:9999',
          UNSAFE_UNRELATED_ENV: 'must-not-leak',
        },
      }),
    );
    const out = claudeEnvironment({
      CLAUDE_CONFIG_DIR: tmp,
      ANTHROPIC_AUTH_TOKEN: 'from-process',
      https_proxy: 'http://127.0.0.1:7890',
    });
    assert.equal(out.ANTHROPIC_AUTH_TOKEN, 'from-process');
    assert.equal(out.ANTHROPIC_BASE_URL, 'https://example.invalid');
    assert.equal(out.https_proxy, 'http://127.0.0.1:7890');
    assert.equal(out.HTTPS_PROXY, undefined, '大小写代理变量不重复注入');
    assert.equal(out.UNSAFE_UNRELATED_ENV, undefined);
  } finally {
    cleanupTemp(tmp);
  }
});

test('platform: claudeCommand 支持 .js 入口、带引号 PATH 和各种 .cmd shim', () => {
  const tmp = makeTempDir('vl-cmd-');
  try {
    const directJs = path.join(tmp, 'direct-cli.js');
    fs.writeFileSync(directJs, 'process.exit(0);\n');
    const direct = claudeCommand({ VIBE_LEARNING_CLAUDE: directJs });
    assert.equal(direct.file, process.execPath);
    assert.deepEqual(direct.args, [directJs]);
    assert.throws(() => claudeCommand({ VIBE_LEARNING_CLAUDE: path.join(tmp, 'missing.exe') }), /找不到/);

    if (process.platform === 'win32') {
      // 标准 npm shim
      const npmDir = path.join(tmp, 'npm dir');
      const npmCli = path.join(npmDir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
      fs.mkdirSync(path.dirname(npmCli), { recursive: true });
      fs.writeFileSync(npmCli, 'process.exit(0);\n');
      const npmShim = path.join(npmDir, 'claude.cmd');
      fs.writeFileSync(npmShim, '@echo off\r\n');
      const resolvedNpm = claudeCommand({ Path: `;"${npmDir}";` });
      assert.equal(resolvedNpm.file, process.execPath);
      assert.deepEqual(resolvedNpm.args, [npmCli]);

      // 自定义 pnpm / yarn 风格相对路径 shim
      const pnpmDir = path.join(tmp, 'pnpm dir');
      const pnpmCli = path.join(pnpmDir, 'global', '5', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
      fs.mkdirSync(path.dirname(pnpmCli), { recursive: true });
      fs.writeFileSync(pnpmCli, 'process.exit(0);\n');
      const pnpmShim = path.join(pnpmDir, 'claude.cmd');
      fs.writeFileSync(pnpmShim, '@ECHO off\r\n"%_prog%" "%~dp0\\global\\5\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
      const resolvedPnpm = claudeCommand({ VIBE_LEARNING_CLAUDE: pnpmShim });
      assert.equal(resolvedPnpm.file, process.execPath);
      assert.deepEqual(resolvedPnpm.args, [pnpmCli]);
    }
  } finally {
    cleanupTemp(tmp);
  }
});

test('platform: claudeIsolationArgs 自动识别 --safe-mode 与旧版降级参数', () => {
  const tmp = makeTempDir('vl-iso-');
  try {
    const modern = path.join(tmp, 'modern.js');
    fs.writeFileSync(modern, 'console.log("--safe-mode --strict-mcp-config");\n');
    assert.deepEqual(claudeIsolationArgs({ VIBE_LEARNING_CLAUDE: modern }), ['--safe-mode']);

    const legacy = path.join(tmp, 'legacy.js');
    fs.writeFileSync(legacy, 'console.log("--setting-sources --disable-slash-commands --settings");\n');
    const legacyArgs = claudeIsolationArgs({ VIBE_LEARNING_CLAUDE: legacy });
    assert.equal(legacyArgs[0], '--setting-sources');
    assert.equal(legacyArgs[1], '');
    assert.ok(legacyArgs.includes('--disable-slash-commands'));
    const parsed = JSON.parse(legacyArgs[legacyArgs.indexOf('--settings') + 1]);
    assert.equal(parsed.disableAllHooks, true);
    assert.equal(parsed.autoMemoryEnabled, false);
    assert.deepEqual(parsed.claudeMdExcludes, ['**']);

    const tooOld = path.join(tmp, 'old.js');
    fs.writeFileSync(tooOld, 'console.log("--help");\n');
    assert.throws(() => claudeIsolationArgs({ VIBE_LEARNING_CLAUDE: tooOld }), /版本过旧/);
  } finally {
    cleanupTemp(tmp);
  }
});

test('platform: Windows openBrowser 仅允许本机学习页', { skip: process.platform !== 'win32' }, () => {
  const old = process.env.VIBE_LEARNING_NO_OPEN;
  delete process.env.VIBE_LEARNING_NO_OPEN;
  try {
    assert.throws(() => openBrowser('https://example.com/'), /只打开本机学习页/);
    assert.throws(() => openBrowser('file:///C:/Windows/win.ini'), /只打开本机学习页/);
  } finally {
    if (old !== undefined) process.env.VIBE_LEARNING_NO_OPEN = old;
  }
});

test('Windows: 安装、中文空格路径、快捷方式保护、后台启停、流式问答、删项目和清理子进程', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  const temp = makeTempDir('vl-win 中文 path-');
  const installDir = path.join(temp, 'skill 目录');
  const data = path.join(temp, 'data 目录');
  const appDir = path.join(temp, 'app 启动器');
  const startMenu = path.join(temp, '开始菜单');
  const desktop = path.join(temp, '桌面');
  const mock = path.join(temp, 'cli with spaces');
  const cli = path.join(mock, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  const shim = path.join(mock, 'claude.cmd');

  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.mkdirSync(desktop, { recursive: true });
  fs.writeFileSync(shim, '@echo off\r\n');
  fs.writeFileSync(cli, `
    const fs = require('node:fs');
    if (process.argv.includes('--version')) { console.log('mock'); process.exit(); }
    if (process.argv.includes('--help')) { console.log('--setting-sources --disable-slash-commands --settings'); process.exit(); }
    if (process.argv.includes('auth')) { console.log('{"loggedIn":true}'); process.exit(); }
    let p = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (s) => { p += s; });
    process.stdin.on('end', () => {
      if (!process.argv.includes('--disable-slash-commands')) process.exit(2);
      const settings = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1]);
      if (!settings.disableAllHooks || settings.autoMemoryEnabled !== false || settings.claudeMdExcludes[0] !== '**') process.exit(2);
      if (p === 'wait') {
        fs.writeFileSync('running-pid', String(process.pid));
        setTimeout(() => {}, 60000);
        return;
      }
      const answer = p === 'Windows smoke'
        ? '中文流式回答 & % " test'
        : JSON.stringify({ title: 'Windows 测试', scope: '测试', brief: '本地替身', starters: ['为什么？'] });
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer } } }));
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: answer }));
    });
  `);

  // 预先在桌面放一个其他程序的同名快捷方式，验证安装不会覆盖它
  const unrelatedLink = path.join(desktop, 'Vibe Learning.lnk');
  const makeUnrelated = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${unrelatedLink.replaceAll("'", "''")}'); $s.TargetPath = 'C:\\Windows\\notepad.exe'; $s.Description = 'Other App'; $s.Save()`;
  execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(makeUnrelated, 'utf16le').toString('base64')], { windowsHide: true });

  assert.ok(findBrowser(), '安装 Chrome/Edge 后再跑检查');
  const port = await freePort();
  const env = {
    ...process.env,
    VIBE_LEARNING_SOURCE: HERE,
    VIBE_LEARNING_DIR: installDir,
    VIBE_LEARNING_HOME: data,
    VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_NO_OPEN: '1',
    VIBE_LEARNING_CLAUDE: shim,
    VIBE_LEARNING_APP_DIR: appDir,
    VIBE_LEARNING_START_MENU: startMenu,
    VIBE_LEARNING_DESKTOP: desktop,
    ANTHROPIC_AUTH_TOKEN: 'secret-must-not-be-written-to-launcher',
  };
  const installedServe = path.join(installDir, 'serve.mjs');
  const command = (...args) => execFileSync(process.execPath, [installedServe, ...args], { cwd: installDir, env, windowsHide: true, encoding: 'utf8', timeout: 25000 });
  const base = `http://127.0.0.1:${port}`;
  const headers = { Origin: base, 'Content-Type': 'application/json' };

  try {
    // 1. 走完整 install.ps1（使用 VIBE_LEARNING_SOURCE 本地源）
    execFileSync(
      powershellExe(),
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'install.ps1')],
      { env, windowsHide: true, encoding: 'utf8', timeout: 30000 },
    );

    const launcher = path.join(appDir, 'Start Vibe Learning.ps1');
    assert.ok(fs.existsSync(installedServe), '程序已安装到 VIBE_LEARNING_DIR');
    assert.equal(fs.readFileSync(launcher).subarray(0, 3).toString('hex'), 'efbbbf', '启动脚本带 UTF-8 BOM');
    assert.doesNotMatch(fs.readFileSync(launcher, 'utf8'), /secret-must-not-be-written/, '凭据不写入启动脚本');
    assert.ok(fs.existsSync(path.join(appDir, 'icon.ico')), '已复制独立图标');
    assert.ok(fs.existsSync(path.join(startMenu, 'Vibe Learning.lnk')), '已生成开始菜单快捷方式');

    // 验证桌面上的其他同名快捷方式没有被覆盖
    const checkLink = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${unrelatedLink.replaceAll("'", "''")}'); Write-Output $s.Description`;
    const desc = execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(checkLink, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8' }).trim();
    assert.equal(desc, 'Other App', '保留桌面已有的非本程序同名快捷方式');

    // 2. 通过启动入口启动后台服务
    execFileSync(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', launcher],
      { env, windowsHide: true, timeout: 15000 },
    );
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { ready = (await request(base + '/__vl')).ok; if (ready) break; } catch { /* 等服务起来 */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(ready, '启动入口能拉起后台服务');

    // 3. 复用与基础接口校验
    const first = await (await request(base + '/__vl')).json();
    command();
    assert.equal((await (await request(base + '/__vl')).json()).pid, first.pid, '重复启动复用同一服务');
    assert.match(await (await request(base)).text(), /Vibe Learning/);
    assert.equal((await request(base + '/_vendor/marked.min.js')).status, 200);
    assert.equal((await request(base + '/api/new', { method: 'POST', headers: { ...headers, Origin: 'https://invalid.example' }, body: '{}' })).status, 403);

    // 4. 新建项目、流式问答、持久化与文件读取
    const created = await request(base + '/api/new', { method: 'POST', headers, body: JSON.stringify({ q: '中文问题' }) });
    assert.equal(created.status, 200);
    const { slug } = await created.json();
    assert.equal((await request(`${base}/${slug}/`)).status, 200);

    const askRes = await request(`${base}/${slug}/api/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tools: false, turns: [{ role: 'user', content: 'Windows smoke' }] }),
    });
    const chunks = (await askRes.text()).trim().split('\n').map((s) => JSON.parse(s));
    assert.ok(chunks.some((c) => c.meta && typeof c.meta.contextWindow === 'number'));
    assert.equal(chunks.find((c) => typeof c.delta === 'string')?.delta, '中文流式回答 & % " test');
    assert.equal(chunks.at(-1).done, true);

    const payload = { q: '中文', at: new Date().toISOString(), blocks: [{ t: 'text', md: '持久化' }] };
    const saved = await (await request(`${base}/${slug}/api/add?col=qa`, { method: 'POST', headers, body: JSON.stringify(payload) })).json();
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, slug, 'data', 'qa', saved.id + '.json'), 'utf8')).q, '中文');

    fs.writeFileSync(path.join(data, slug, 'files', 'note.md'), '笔记内容', 'utf8');
    const fileRes = await (await request(`${base}/${slug}/api/file?name=note.md`)).json();
    assert.equal(fileRes.text, '笔记内容');

    // 5. 源文件更新时，打开入口能识别并重启后台服务（改的是临时安装目录的副本，不碰仓库源文件）
    const installedPlatform = path.join(installDir, 'platform.mjs');
    const before = fs.statSync(installedPlatform);
    fs.utimesSync(installedPlatform, before.atime, new Date(Date.now() + 2000));
    const pidBefore = (await (await request(base + '/__vl')).json()).pid;
    command();
    assert.notEqual((await (await request(base + '/__vl')).json()).pid, pidBefore, '代码更新后自动重启服务');

    // 6. 正在跑 AI 子进程时删除项目：先杀进程释放目录锁，再移入 _deleted/（验证 Windows cwd 锁修复）
    const created2 = await (await request(base + '/api/new', { method: 'POST', headers, body: JSON.stringify({ q: '删除测试' }) })).json();
    const slug2 = created2.slug;
    const waitDelete = request(`${base}/${slug2}/api/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tools: false, turns: [{ role: 'user', content: 'wait' }] }),
    }).then((r) => r.text()).catch(() => null);
    const pidFile2 = path.join(data, slug2, 'running-pid');
    for (let i = 0; i < 100 && !fs.existsSync(pidFile2); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(pidFile2), '待删项目的 AI 子进程已运行');
    const delRes = await request(`${base}/api/project?slug=${slug2}`, { method: 'DELETE', headers: { Origin: base } });
    assert.equal(delRes.status, 200, '有活跃 AI 子进程时也能正常删除项目');
    await waitDelete;
    assert.ok(!fs.existsSync(path.join(data, slug2)), '项目已移出数据根目录');

    // 7. 停止服务时取消正在进行的 AI 请求，不遗留孤儿进程
    const pending = request(`${base}/${slug}/api/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tools: false, turns: [{ role: 'user', content: 'wait' }] }),
    }).then((r) => r.text()).catch(() => null);
    const pidFile = path.join(data, slug, 'running-pid');
    for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(pidFile), 'AI 子进程已启动');
    const agentPid = Number(fs.readFileSync(pidFile, 'utf8'));
    command('stop');
    await pending;
    // 给 taskkill 极短缓冲再确认进程已退出
    let alive = true;
    for (let i = 0; i < 40 && alive; i++) {
      try { process.kill(agentPid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
    }
    assert.equal(alive, false, '停止服务时取消正在进行的 AI 请求');
  } finally {
    try { command('stop'); } catch { /* 已停 */ }
    cleanupTemp(temp);
  }
});
