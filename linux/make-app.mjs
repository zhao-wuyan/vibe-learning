#!/usr/bin/env node
// 在 Linux 上生成「Vibe Learning」启动脚本和桌面入口（.desktop）：
//   - 有桌面环境时，在 ~/.local/share/applications/ 和桌面放快捷方式（图标直接用 mac/icon.svg）
//   - 无桌面环境（SSH 服务器 / 容器 / WSL）时，只生成启动脚本，不报错
// 用法：node linux/make-app.mjs [applications 目录]
// 测试或定制可用 VIBE_LEARNING_APP_DIR、VIBE_LEARNING_DESKTOP（设为 none 可跳过桌面快捷方式）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCommand, hasLinuxDesktop, ompCommand } from '../platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const NAME = 'Vibe Learning';
const ENV_KEYS = [
  'VIBE_LEARNING_HOME',
  'VIBE_LEARNING_HOST',
  'VIBE_LEARNING_PORT',
  'VIBE_LEARNING_TRUSTED_HOSTS',
  'VIBE_LEARNING_AUTO_EASYTIER',
  'VIBE_LEARNING_BACKEND',
  'VIBE_LEARNING_OMP',
  'VISUAL_LEARNING_HOME',
  'VISUAL_LEARNING_PORT',
  'VIBE_LEARNING_CLAUDE',
];

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function writeDesktopFile(filePath, content) {
  if (fs.existsSync(filePath)) {
    let existing = '';
    try { existing = fs.readFileSync(filePath, 'utf8'); } catch { /* 读不出来就当不是 */ }
    if (!existing.includes('X-Vibe-Learning=true')) return false;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  return true;
}

export function makeLinuxApp(destArg, { env = process.env, forceDesktop } = {}) {
  const desktopPresent = forceDesktop !== undefined ? Boolean(forceDesktop) : hasLinuxDesktop(env);
  const customAppDir = destArg || env.VIBE_LEARNING_APP_DIR || '';
  const xdgData = env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const appDir = path.resolve(customAppDir || path.join(xdgData, 'applications'));
  const launcherDir = customAppDir ? path.join(appDir, '_vibe-learning') : path.join(xdgData, 'vibe-learning');
  fs.mkdirSync(launcherDir, { recursive: true });

  // 图标直接用原版 SVG（Linux 桌面原生支持）
  const srcIcon = path.join(REPO, 'mac', 'icon.svg');
  const dstIcon = path.join(launcherDir, 'icon.svg');
  if (fs.existsSync(srcIcon)) fs.copyFileSync(srcIcon, dstIcon);

  // 记住 node、omp、claude 所在目录和显式环境变量（不写任何凭据或令牌）
  const extraPathDirs = [path.dirname(process.execPath)];
  try {
    const ompCmd = ompCommand(env);
    extraPathDirs.push(path.dirname(ompCmd.file));
  } catch { /* 未装 omp 忽略 */ }
  try {
    const cmd = claudeCommand(env);
    extraPathDirs.push(path.dirname(cmd.file));
  } catch { /* 未装 claude 忽略 */ }
  const mergedPath = [...new Set([...extraPathDirs, ...(env.PATH ? env.PATH.split(':') : [])].filter(Boolean))].join(':');
  const exports = [
    ['PATH', mergedPath],
    ...ENV_KEYS.map((k) => [k, env[k]]),
  ].filter(([, v]) => v).map(([k, v]) => `export ${k}=${shQuote(v)}`);

  const launcher = path.join(launcherDir, 'launcher.sh');
  const script = `#!/bin/sh
# 由 ${path.join(REPO, 'linux', 'make-app.mjs')} 生成。服务没开就在后台开起来，有桌面时打开首页。
${exports.join('\n')}
out=$(${shQuote(process.execPath)} ${shQuote(path.join(REPO, 'serve.mjs'))} 2>&1) && exit 0
if [ -n "\${DISPLAY:-}\${WAYLAND_DISPLAY:-}" ]; then
  if command -v zenity >/dev/null 2>&1; then zenity --error --title="${NAME} 没能打开" --text="$out" >/dev/null 2>&1 || true
  elif command -v kdialog >/dev/null 2>&1; then kdialog --error "$out" --title "${NAME} 没能打开" >/dev/null 2>&1 || true
  elif command -v notify-send >/dev/null 2>&1; then notify-send "${NAME} 没能打开" "$out" >/dev/null 2>&1 || true
  fi
fi
printf '%s\\n' "$out" >&2
exit 1
`;
  fs.writeFileSync(launcher, script, { mode: 0o755 });

  const notes = [];
  const created = [];
  const headless = !desktopPresent && !customAppDir && !env.VIBE_LEARNING_DESKTOP;

  if (!headless) {
    const desktopEntry = `[Desktop Entry]
Type=Application
Name=${NAME}
Comment=问一句，AI 边讲边画一张图讲给你听
Exec=${launcher.includes(' ') ? `"${launcher}"` : launcher}
Icon=${dstIcon}
Terminal=false
Categories=Education;Utility;
StartupNotify=false
X-Vibe-Learning=true
`;

    try {
      const appFile = path.join(appDir, 'vibe-learning.desktop');
      if (writeDesktopFile(appFile, desktopEntry)) {
        created.push({ label: '应用菜单', path: appFile });
        console.log(`应用菜单放了快捷方式：${appFile}`);
      } else {
        console.log(`应用菜单里已经有一个别的「${NAME}」，没有动它。`);
      }
    } catch {
      notes.push(`应用菜单快捷方式没放上（没有权限）。可以直接运行 ${launcher}。`);
    }

    let desktopDir = '';
    if (env.VIBE_LEARNING_DESKTOP !== undefined) {
      const v = env.VIBE_LEARNING_DESKTOP.trim();
      desktopDir = !v || v.toLowerCase() === 'none' ? '' : path.resolve(v);
    } else {
      const def = path.join(os.homedir(), 'Desktop');
      if (fs.existsSync(def)) desktopDir = def;
    }

    if (desktopDir) {
      try {
        const deskFile = path.join(desktopDir, `${NAME}.desktop`);
        if (writeDesktopFile(deskFile, desktopEntry)) {
          created.push({ label: '桌面', path: deskFile });
          console.log(`桌面上放了快捷方式：${deskFile}`);
        } else {
          console.log(`桌面上已经有一个别的「${NAME}」，没有动它。`);
        }
      } catch {
        notes.push(`桌面上的快捷方式没放上（没有权限）。可以在应用菜单里找 ${NAME}，或直接运行 ${launcher}。`);
      }
    }
  }

  console.log(`启动脚本做好了：${launcher}`);
  return { launcher, iconPath: dstIcon, headless, created, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'linux') {
    console.error('只能在 Linux 上直接运行。');
    process.exit(1);
  }
  makeLinuxApp(process.argv[2]);
}
