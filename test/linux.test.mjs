// Linux 启动器（有桌面 + 无桌面）与 install.sh 跨平台校验测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeLinuxApp } from '../linux/make-app.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('linux: makeLinuxApp 桌面模式生成 .desktop、图标且不覆盖他人快捷方式', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-linux-desk-'));
  try {
    const appDir = path.join(tmp, 'apps');
    const desktopDir = path.join(tmp, 'Desktop');
    fs.mkdirSync(desktopDir, { recursive: true });
    // 预先放一个非本程序的同名 .desktop
    const unrelated = path.join(desktopDir, 'Vibe Learning.desktop');
    fs.writeFileSync(unrelated, '[Desktop Entry]\nName=Vibe Learning\nExec=/usr/bin/other\n');

    const res = makeLinuxApp(appDir, {
      forceDesktop: true,
      env: {
        PATH: '/usr/bin',
        VIBE_LEARNING_HOME: path.join(tmp, 'data'),
        VIBE_LEARNING_HOST: '0.0.0.0',
        VIBE_LEARNING_TRUSTED_HOSTS: '100.64.0.0/10',
        VIBE_LEARNING_DESKTOP: desktopDir,
        ANTHROPIC_AUTH_TOKEN: 'secret-must-not-leak',
      },
    });
    assert.equal(res.headless, false);
    assert.ok(fs.existsSync(res.launcher));
    assert.ok(fs.existsSync(res.iconPath));
    const script = fs.readFileSync(res.launcher, 'utf8');
    assert.match(script, /serve\.mjs/);
    assert.match(script, /VIBE_LEARNING_TRUSTED_HOSTS/);
    assert.doesNotMatch(script, /secret-must-not-leak/, '凭据不写入启动脚本');

    const appDesktop = path.join(appDir, 'vibe-learning.desktop');
    assert.ok(fs.existsSync(appDesktop));
    const entry = fs.readFileSync(appDesktop, 'utf8');
    assert.match(entry, /X-Vibe-Learning=true/);
    assert.match(entry, /Icon=/);

    // 桌面已有非本程序的 .desktop 必须保留不动
    assert.match(fs.readFileSync(unrelated, 'utf8'), /\/usr\/bin\/other/);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
});

test('linux: makeLinuxApp 无桌面模式只生成启动脚本，不创建 .desktop', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-linux-headless-'));
  try {
    const res = makeLinuxApp('', {
      forceDesktop: false,
      env: {
        PATH: '/usr/bin',
        XDG_DATA_HOME: path.join(tmp, 'xdg'),
      },
    });
    assert.equal(res.headless, true);
    assert.ok(fs.existsSync(res.launcher));
    assert.equal(res.created.length, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'xdg', 'applications', 'vibe-learning.desktop')), false);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
});

test('linux: install.sh 使用 LF 换行且支持 Darwin 与 Linux', () => {
  const raw = fs.readFileSync(path.join(HERE, 'install.sh'), 'utf8');
  assert.equal(raw.includes('\r\n'), false, 'install.sh 必须使用 LF 换行，避免在 Linux/Mac 报 $CR 错误');
  assert.match(raw, /Linux\)\s+NODE_OS="linux"/);
  assert.match(raw, /sha256sum/);
  // 如果环境里有 bash（Linux / Mac / Git Bash / WSL），通过 stdin 做一次语法检查
  try {
    execFileSync('bash', ['-n'], { input: raw, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
});
