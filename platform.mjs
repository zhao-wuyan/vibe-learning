// 系统差异集中在这里：找 Claude Code、处理隔离参数与连接环境、打开浏览器、找 Chrome/Edge、清理子进程和文件锁。
// 提示词始终走 stdin，不经 cmd.exe 或 shell 拼接参数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';

export function powershellExe() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function pathEntries(env) {
  const key = IS_WIN ? Object.keys(env).find((k) => k.toLowerCase() === 'path') : 'PATH';
  const raw = key ? env[key] : '';
  return String(raw || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
}

// 解析 npm / pnpm / yarn / Volta 等在 Windows 上生成的 .cmd 包装脚本，找到真正要交给 node 执行的 .js 入口。
function resolveCmdShim(shimPath) {
  const dir = path.dirname(shimPath);
  const standard = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  if (isFile(standard)) return standard;
  let text = '';
  try { text = fs.readFileSync(shimPath, 'utf8'); } catch { return null; }
  const patterns = [
    /"%(?:~dp0|dp0%?)\\?([^"\r\n]+\.(?:c|m)?js)"/gi,
    /%(?:~dp0|dp0%?)\\?([^\s"\r\n]+\.(?:c|m)?js)/gi,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const candidate = path.resolve(dir, m[1].replace(/\\/g, path.sep));
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export function claudeCommand(env = process.env) {
  const override = env.VIBE_LEARNING_CLAUDE;
  const dirs = pathEntries(env);
  const candidates = override
    ? [override]
    : IS_WIN
      ? [
          ...dirs.flatMap((d) => [path.join(d, 'claude.exe'), path.join(d, 'claude.cmd')]),
          path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
          path.join(os.homedir(), '.claude', 'local', 'claude.exe'),
          env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe') : '',
          env.APPDATA ? path.join(env.APPDATA, 'npm', 'claude.cmd') : '',
        ].filter(Boolean)
      : [
          ...dirs.map((d) => path.join(d, 'claude')),
          path.join(os.homedir(), '.local', 'bin', 'claude'),
          path.join(os.homedir(), '.claude', 'local', 'claude'),
          '/opt/homebrew/bin/claude',
          '/usr/local/bin/claude',
        ];

  const seen = new Set();
  for (const file of candidates) {
    const norm = IS_WIN ? file.toLowerCase() : file;
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (!isFile(file)) continue;
    if (/\.(?:c|m)?js$/i.test(file)) return { file: process.execPath, args: [file] };
    if (IS_WIN && /\.(?:cmd|bat)$/i.test(file)) {
      // 不经 cmd.exe 调 shim，避免中文、空格和 & % ^ 等元字符破坏参数
      const cli = resolveCmdShim(file);
      if (cli) return { file: process.execPath, args: [cli] };
      if (override) {
        const e = new Error(`VIBE_LEARNING_CLAUDE 指向的脚本找不到对应的 cli.js：${file}`);
        e.code = 'ENOENT';
        throw e;
      }
      continue;
    }
    return { file, args: [] };
  }
  const e = new Error(IS_WIN
    ? '找不到可运行的 Claude Code。先装好 Claude Code 并登录，或用环境变量 VIBE_LEARNING_CLAUDE 指定 claude.exe 的完整路径。'
    : '找不到可运行的 Claude Code（claude 命令）。先装好它并登录，再试一次。');
  e.code = 'ENOENT';
  throw e;
}

export function spawnClaude(args, options = {}) {
  const command = claudeCommand(options.env);
  return spawn(command.file, [...command.args, ...args], { ...options, windowsHide: true });
}

export function claudeSync(args, options = {}) {
  const command = claudeCommand(options.env);
  return execFileSync(command.file, [...command.args, ...args], { windowsHide: true, ...options });
}

// 隔离个人指令的同时，保留用户 ~/.claude/settings.json 里的连接、代理和模型映射配置。
// 凭据只留在子进程内存里，不写入项目、日志或启动入口；也不读项目级 settings.json。
const CONNECTION_KEYS = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'AWS_PROFILE', 'AWS_REGION', 'ANTHROPIC_VERTEX_PROJECT_ID', 'CLOUD_ML_REGION',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
];

export function claudeEnvironment(base = process.env) {
  const env = { ...base };
  const dir = base.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  let configured;
  try {
    configured = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''))?.env;
  } catch {
    return env;
  }
  if (!configured || typeof configured !== 'object') return env;
  const existingLower = new Set(Object.keys(env).map((k) => k.toLowerCase()));
  for (const key of CONNECTION_KEYS) {
    if (typeof configured[key] !== 'string') continue;
    // Windows 环境变量不区分大小写；代理变量在各平台也避免大小写同时出现造成冲突
    const caseInsensitive = IS_WIN || /proxy$/i.test(key);
    const alreadySet = caseInsensitive ? existingLower.has(key.toLowerCase()) : env[key] !== undefined;
    if (!alreadySet) {
      env[key] = configured[key];
      existingLower.add(key.toLowerCase());
    }
  }
  return env;
}

const isolationCache = new Map();
export function claudeIsolationArgs(env = process.env) {
  const command = claudeCommand(env);
  const key = JSON.stringify(command);
  if (isolationCache.has(key)) return isolationCache.get(key);
  const help = claudeSync(['--help'], { env, encoding: 'utf8', timeout: 15000 });
  let args;
  if (help.includes('--safe-mode')) {
    args = ['--safe-mode'];
  } else {
    for (const flag of ['--setting-sources', '--disable-slash-commands', '--settings']) {
      if (!help.includes(flag)) throw new Error('Claude Code 版本过旧，请更新后重试（缺少 ' + flag + '）。');
    }
    args = ['--setting-sources', '', '--disable-slash-commands', '--settings', JSON.stringify({
      disableAllHooks: true,
      autoMemoryEnabled: false,
      claudeMdExcludes: ['**'],
    })];
  }
  isolationCache.set(key, args);
  return args;
}

export function openBrowser(url) {
  if (process.env.VIBE_LEARNING_NO_OPEN) return;
  if (IS_WIN) {
    // 只打开本机学习页；用 EncodedCommand 避开 cmd 对 &、% 等字符的展开
    const u = new URL(url);
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
      throw new Error('只打开本机学习页');
    }
    const psCmd = `Start-Process -FilePath '${url.replaceAll("'", "''")}'`;
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(psCmd, 'utf16le').toString('base64')],
      { windowsHide: true },
      (e) => { if (e) console.error('请手动打开：' + url); },
    );
  } else {
    execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], (e) => {
      if (e) console.error('请手动打开：' + url);
    });
  }
}

export function findBrowser() {
  const winDirs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  return [
    process.env.CHROME,
    ...winDirs.flatMap((d) => [
      path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean).find((f) => fs.existsSync(f));
}

export function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN && child.pid) {
    // Windows 上直接 kill 只结束父进程；用 taskkill /T 一起清掉子进程，避免残留进程锁住项目目录
    const tk = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const p = spawn(tk, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => { try { child.kill(); } catch { /* 已退出 */ } });
    p.unref();
    return;
  }
  try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
export function moveSync(from, to) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      if (!IS_WIN || i >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(SLEEP_BUF, 0, 0, Math.min(20 * (i + 1), 100));
    }
  }
}
