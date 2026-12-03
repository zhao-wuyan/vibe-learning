#!/usr/bin/env node
// 装好以后做的事：install.sh / install.ps1 最后运行它。图标坏了、程序挪了地方，也可以单独运行：node setup.mjs
//   1. 确认本机已安装 OMP（oh-my-pi）或 Claude Code（任一可用即放行）
//   2. 生成「Vibe Learning」启动图标（Mac：mac/make-app.mjs；Windows：windows/make-app.mjs；Linux：linux/make-app.mjs）
//   3. 桌面上放一个快捷方式（Windows 同时放开始菜单；无桌面 Linux 自动跳过图形快捷方式）
//   4. 打开它：服务在后台开起来，有桌面时打开首页
//   5. 打印几句用法
// 测试用的环境变量：VIBE_LEARNING_APP_DIR（图标/启动入口放哪）、VIBE_LEARNING_DESKTOP（桌面快捷方式放哪）、
// VIBE_LEARNING_START_MENU（Windows 开始菜单快捷方式放哪）、VIBE_LEARNING_NO_OPEN（不打开）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeSync, detectAvailableBackends, detectEasyTier, formatHostForUrl } from './platform.mjs';
import { makeWindowsApp } from './windows/make-app.mjs';
import { makeLinuxApp } from './linux/make-app.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';
const DATA = process.env.VIBE_LEARNING_HOME || process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
const PORT = Number(process.env.VIBE_LEARNING_PORT || process.env.VISUAL_LEARNING_PORT) || 4178;
let savedSettings = {};
try { savedSettings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')) || {}; } catch { /* 还没有 */ }
const HOST = String(process.env.VIBE_LEARNING_HOST || savedSettings.host || '127.0.0.1').trim() || '127.0.0.1';
const LOCAL_HOST = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
const BASE = `http://${formatHostForUrl(LOCAL_HOST)}:${PORT}`;
const notes = [];

if (!IS_MAC && !IS_WIN && !IS_LINUX) {
  console.error('Vibe Learning 目前只支持 Mac、Windows 和 Linux。');
  process.exit(1);
}

// 1. AI CLI（OMP 优先，兼容 Claude Code）
const backends = detectAvailableBackends(process.env);
if (!backends.omp && !backends.claude) {
  console.error('找不到 OMP（omp）或 Claude Code（claude）命令。请先安装任一 CLI 并登录后，再运行一次。');
  process.exit(1);
}
if (backends.claude) {
  try {
    const st = JSON.parse(claudeSync(['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }));
    if (st && st.loggedIn === false) notes.push('Claude Code 还没登录：如果打算切到 Claude 后端，可在终端运行 claude 登录一次。');
  } catch { /* 老版本没有这条命令，不管它 */ }
}

// 2 & 3. 图标和快捷方式
fs.mkdirSync(DATA, { recursive: true });
let macApp = '';
let headlessLinux = false;
let linuxLauncher = '';

if (IS_MAC) {
  const APP_DIR = process.env.VIBE_LEARNING_APP_DIR || (writable('/Applications') ? '/Applications' : path.join(os.homedir(), 'Applications'));
  const DESKTOP = process.env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
  macApp = path.join(APP_DIR, NAME + '.app');
  fs.mkdirSync(APP_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(HERE, 'mac', 'make-app.mjs'), APP_DIR], { stdio: 'inherit' });

  // 桌面快捷方式：一个指向图标的链接；那里已经有别的同名东西就不动
  const link = path.join(DESKTOP, NAME);
  try {
    let st = null;
    try { st = fs.lstatSync(link); } catch { /* 没有 */ }
    if (st && st.isSymbolicLink()) fs.unlinkSync(link);
    if (!st || st.isSymbolicLink()) {
      fs.symlinkSync(macApp, link);
      console.log(`桌面上放了快捷方式：${link}`);
    } else console.log(`桌面上已经有一个「${NAME}」，没有动它。`);
  } catch {
    notes.push(`桌面上的快捷方式没放上（没有权限）。可以在「应用程序」里找到 ${NAME}，把它拖到桌面或程序坞。`);
  }
} else if (IS_WIN) {
  const res = makeWindowsApp(process.env.VIBE_LEARNING_APP_DIR);
  notes.push(...res.notes);
} else {
  const res = makeLinuxApp(process.env.VIBE_LEARNING_APP_DIR);
  headlessLinux = res.headless;
  linuxLauncher = res.launcher;
  notes.push(...res.notes);
}

// 4. 打开：服务在后台开起来（代码更新过就重启），有桌面时再打开浏览器
let up = false;
if (!process.env.VIBE_LEARNING_NO_OPEN) {
  try {
    if (IS_MAC) execFileSync('/usr/bin/open', [macApp]);
    else {
      const childEnv = headlessLinux ? { ...process.env, VIBE_LEARNING_NO_OPEN: '1' } : process.env;
      execFileSync(process.execPath, [path.join(HERE, 'serve.mjs')], { env: childEnv, windowsHide: true, stdio: 'inherit' });
    }
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        up = (await (await fetch(`${BASE}/__vl`, { signal: AbortSignal.timeout(500) })).json()).app === 'vibe-learning';
      } catch { /* 还没起来 */ }
    }
  } catch { /* 下面说 */ }
  if (!up) notes.push(`服务没能自动拉起。运行 node ${path.join(HERE, 'serve.mjs')} 试试；还不行，看日志 ${path.join(DATA, 'server.log')}。`);
}

// 5. 用法
const et = savedSettings.autoTrustEasyTier !== false && process.env.VIBE_LEARNING_AUTO_EASYTIER !== '0'
  ? detectEasyTier()
  : { entries: [] };
const etLines = et.entries.map((e) => `  · EasyTier 虚拟局域网直连（${e.iface}）：http://${formatHostForUrl(e.ip)}:${PORT}/（已自动可信 ${e.cidr}）`);

const openHint = IS_MAC
  ? `点桌面上的「${NAME}」（「应用程序」里也有，可以拖到程序坞）`
  : IS_WIN
    ? `点桌面上的「${NAME}」（开始菜单里也能搜到）`
    : headlessLinux
      ? `运行 ${linuxLauncher}（或 node ${path.join(HERE, 'serve.mjs')}）在后台启动服务；无桌面可通过 EasyTier 虚拟 IP 或 SSH 端口转发（ssh -L ${PORT}:127.0.0.1:${PORT} <用户>@<服务器>）访问`
      : `在应用菜单或桌面点「${NAME}」（或运行 ${linuxLauncher}）`;
const dataDisplay = DATA.startsWith(os.homedir()) ? '~' + DATA.slice(os.homedir().length) : DATA;
const statusLine = up
  ? (headlessLinux ? `后台服务已经启动（${BASE}/）。` : '浏览器里已经打开了首页。')
  : '';

const backendDesc = backends.omp && backends.claude
  ? 'OMP（默认优先）和 Claude Code（备用）'
  : backends.omp
    ? 'OMP'
    : 'Claude Code';
console.log(`
✓ Vibe Learning 装好了。${statusLine}

以后怎么打开
  · ${openHint}
  · 或者在 OMP / Claude Code 里打 /vibe-learning${etLines.length ? '\n' + etLines.join('\n') : ''}

怎么用
  1. 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
  2. 哪一段没看懂，用鼠标选中它，点「追问」，问答会挂在旁边。
  3. 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把你讲的画出来，帮你改对。
  4. 点首页右上角或学习页顶栏的设置图标（/_settings/），可以切换后端、OMP 角色/模型、思考力度、工具模式与学习者画像。

要知道的
  · 已检测到可用 AI 后端：${backendDesc}。使用的是你自己本机 CLI 的登录和额度。
  · 学习记录只存在这台电脑上（${dataDisplay}）。
  · AI 默认只读得到每个学习项目自己的文件夹和指定的 sources 路径；如需读取整台电脑文件，可在本机浏览器打开 /_settings/ 开启。
  · 虚拟局域网：已自动识别本机 EasyTier 虚拟网卡与网段；使用 Tailscale / ZeroTier / WireGuard 等时，可在 ${dataDisplay}/settings.json 里配置 host 和 trustedHosts。
${notes.length ? '\n还要注意\n' + notes.map((n) => '  · ' + n).join('\n') + '\n' : ''}`);

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}
