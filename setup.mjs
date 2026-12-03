#!/usr/bin/env node
// 装好以后做的事：install.sh / install.ps1 最后运行它。图标坏了、程序挪了地方，也可以单独运行：node setup.mjs
//   1. 确认 Claude Code 在、登录了
//   2. 生成「Vibe Learning」启动图标（Mac：mac/make-app.mjs；Windows：windows/make-app.mjs）
//   3. 桌面上放一个快捷方式（Windows 同时放进开始菜单）
//   4. 打开它：服务在后台开起来，浏览器打开首页
//   5. 打印几句用法
// 测试用的环境变量：VIBE_LEARNING_APP_DIR（图标/启动入口放哪）、VIBE_LEARNING_DESKTOP（桌面快捷方式放哪）、
// VIBE_LEARNING_START_MENU（Windows 开始菜单快捷方式放哪）、VIBE_LEARNING_NO_OPEN（不打开）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeCommand, claudeSync } from './platform.mjs';
import { makeWindowsApp } from './windows/make-app.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const DATA = process.env.VIBE_LEARNING_HOME || process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
const PORT = Number(process.env.VIBE_LEARNING_PORT || process.env.VISUAL_LEARNING_PORT) || 4178;
const notes = [];

if (!IS_MAC && !IS_WIN) {
  console.error('Vibe Learning 目前只支持 Mac 和 Windows。');
  process.exit(1);
}

// 1. Claude Code
try {
  claudeCommand(process.env);
} catch (e) {
  console.error(e.message || '找不到 Claude Code（claude 命令）。先装好它并登录，再运行一次。');
  process.exit(1);
}
try {
  const st = JSON.parse(claudeSync(['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }));
  if (st && st.loggedIn === false) notes.push('Claude Code 还没登录：在终端运行 claude，照提示登录一次，再回来用。');
} catch { /* 老版本没有这条命令，不管它 */ }

// 2 & 3. 图标和快捷方式
fs.mkdirSync(DATA, { recursive: true });
let macApp = '';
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
} else {
  const res = makeWindowsApp(process.env.VIBE_LEARNING_APP_DIR);
  notes.push(...res.notes);
}

// 4. 打开：服务在后台开起来（代码更新过就重启），再打开浏览器
let up = false;
if (!process.env.VIBE_LEARNING_NO_OPEN) {
  try {
    if (IS_MAC) execFileSync('/usr/bin/open', [macApp]);
    else execFileSync(process.execPath, [path.join(HERE, 'serve.mjs')], { windowsHide: true, stdio: 'inherit' });
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        up = (await (await fetch(`http://127.0.0.1:${PORT}/__vl`, { signal: AbortSignal.timeout(500) })).json()).app === 'vibe-learning';
      } catch { /* 还没起来 */ }
    }
  } catch { /* 下面说 */ }
  if (!up) notes.push(`首页没能自动打开。点一下「${NAME}」图标试试；还不行，看日志 ${path.join(DATA, 'server.log')}。`);
}

// 5. 用法
const openHint = IS_MAC
  ? `点桌面上的「${NAME}」（「应用程序」里也有，可以拖到程序坞）`
  : `点桌面上的「${NAME}」（开始菜单里也能搜到）`;
const dataDisplay = DATA.startsWith(os.homedir()) ? '~' + DATA.slice(os.homedir().length) : DATA;

console.log(`
✓ Vibe Learning 装好了。${up ? '浏览器里已经打开了首页。' : ''}

以后怎么打开
  · ${openHint}
  · 或者在 Claude Code 里打 /vibe-learning

怎么用
  1. 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
  2. 哪一段没看懂，用鼠标选中它，点「问 Claude」，问答会挂在旁边。
  3. 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把你讲的画出来，帮你改对。

要知道的
  · 用的是你自己 Claude Code 的额度。每个回答都用 Opus 认真想，比平时聊天花得多。
  · 学习记录只存在这台电脑上（${dataDisplay}）。
  · AI 只读得到每个学习项目自己的文件夹。想让它讲你电脑上的代码、软件，在 Claude Code 里说「让 Vibe Learning 能读我电脑上的文件」。
  · 更新：在 Claude Code 里说「更新 Vibe Learning」。
${notes.length ? '\n还要注意\n' + notes.map((n) => '  · ' + n).join('\n') + '\n' : ''}`);

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}
