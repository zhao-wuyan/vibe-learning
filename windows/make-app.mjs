#!/usr/bin/env node
// 在 Windows 上生成「Vibe Learning」启动入口和快捷方式：双击它，和运行 node serve.mjs 一样，
// 服务没开就在后台开起来，再在浏览器里打开首页，不弹黑框。
// 用法：node windows/make-app.mjs [启动脚本放在哪个文件夹]（默认 %LOCALAPPDATA%\Vibe Learning）
// 启动脚本里记着 node、这个项目的位置，以及 claude 所在目录（不写任何凭据或令牌）。
// 快捷方式默认放进开始菜单和桌面；测试或定制可用 VIBE_LEARNING_APP_DIR、VIBE_LEARNING_START_MENU、VIBE_LEARNING_DESKTOP
// （后两个设为 none 可跳过对应快捷方式）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeCommand, ompCommand, powershellExe } from '../platform.mjs';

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
  'CLAUDE_CODE_GIT_BASH_PATH',
];

const psQuote = (s) => `'${String(s).replaceAll("'", "''")}'`;

function defaultAppDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, NAME);
}

function defaultStartMenuDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
}

function resolveDesktopDir() {
  if (process.env.VIBE_LEARNING_DESKTOP !== undefined) {
    const v = process.env.VIBE_LEARNING_DESKTOP.trim();
    return !v || v.toLowerCase() === 'none' ? '' : path.resolve(v);
  }
  try {
    const out = execFileSync(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    ).trim();
    if (out) return out;
  } catch { /* 退回默认路径 */ }
  return path.join(os.homedir(), 'Desktop');
}

function resolveStartMenuDir() {
  if (process.env.VIBE_LEARNING_START_MENU !== undefined) {
    const v = process.env.VIBE_LEARNING_START_MENU.trim();
    return !v || v.toLowerCase() === 'none' ? '' : path.resolve(v);
  }
  return defaultStartMenuDir();
}

function createShortcut(linkPath, launcherPath, iconPath) {
  const ps = powershellExe();
  const args = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${launcherPath}"`;
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    '$w = New-Object -ComObject WScript.Shell',
    `$link = ${psQuote(linkPath)}`,
    '$s = $w.CreateShortcut($link)',
    "if ((Test-Path -LiteralPath $link) -and $s.Description -ne 'Vibe Learning' -and $s.Arguments -notmatch 'Start Vibe Learning\\.ps1') {",
    "  Write-Output 'SKIP'",
    '  exit 0',
    '}',
    `$s.TargetPath = ${psQuote(ps)}`,
    `$s.Arguments = ${psQuote(args)}`,
    `$s.WorkingDirectory = ${psQuote(REPO)}`,
    `$s.Description = ${psQuote(NAME)}`,
    `$s.IconLocation = ${psQuote(iconPath + ',0')}`,
    '$s.Save()',
    "Write-Output 'OK'",
  ].join('; ');
  const out = execFileSync(
    ps,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 },
  ).trim();
  return out === 'OK';
}

export function makeWindowsApp(destArg) {
  if (process.platform !== 'win32') {
    console.error('只能在 Windows 上用。');
    process.exit(1);
  }
  const dest = path.resolve(destArg || process.env.VIBE_LEARNING_APP_DIR || defaultAppDir());
  fs.mkdirSync(dest, { recursive: true });

  // 把图标复制到启动目录，避免快捷方式依赖仓库原位
  const srcIcon = path.join(HERE, 'icon.ico');
  const dstIcon = path.join(dest, 'icon.ico');
  let iconPath = process.execPath;
  if (fs.existsSync(srcIcon)) {
    fs.copyFileSync(srcIcon, dstIcon);
    iconPath = dstIcon;
  }

  // 记住 node、omp 和 claude 所在目录：从桌面或开始菜单启动时也能找到它们（不写任何凭据）
  const extraPathDirs = [path.dirname(process.execPath)];
  try {
    const ompCmd = ompCommand(process.env);
    extraPathDirs.push(path.dirname(ompCmd.file));
  } catch { /* 未装 omp 忽略 */ }
  try {
    const cmd = claudeCommand(process.env);
    extraPathDirs.push(path.dirname(cmd.file));
  } catch { /* 未装 claude 忽略 */ }
  const uniquePathDirs = [...new Set(extraPathDirs.filter(Boolean))];

  const launcher = path.join(dest, 'Start Vibe Learning.ps1');
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    ...ENV_KEYS.filter((k) => process.env[k]).map((k) => `$env:${k} = ${psQuote(process.env[k])}`),
    ...uniquePathDirs.map((d) => `if (($env:Path -split ';') -notcontains ${psQuote(d)}) { $env:Path = ${psQuote(d)} + ';' + $env:Path }`),
    // 用 -PassThru + WaitForExit() 只等 serve.mjs 本身结束，不等它拉起的后台常驻服务（Start-Process -Wait 会等整棵子进程树）
    `$p = Start-Process -FilePath ${psQuote(process.execPath)} -ArgumentList ${psQuote('"' + path.join(REPO, 'serve.mjs') + '"')} -WorkingDirectory ${psQuote(REPO)} -WindowStyle Hidden -PassThru`,
    '$p.WaitForExit()',
    'if ($p.ExitCode -ne 0) {',
    "  if (-not $env:VIBE_LEARNING_NO_OPEN) {",
    "    $dataDir = if ($env:VIBE_LEARNING_HOME) { $env:VIBE_LEARNING_HOME } else { Join-Path $HOME '.vibe-learning' }",
    "    $logFile = Join-Path $dataDir 'server.log'",
    '    $msg = "启动失败（退出码 $($p.ExitCode)），可能是端口被占用。请查看日志：$logFile"',
    "    (New-Object -ComObject WScript.Shell).Popup($msg, 0, 'Vibe Learning 没能打开', 16) | Out-Null",
    '  }',
    '  exit $p.ExitCode',
    '}',
  ];
  // PowerShell 5.1 需要 UTF-8 BOM 才能正确读取含中文的路径和提示语
  fs.writeFileSync(launcher, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');

  const notes = [];
  const targets = [
    { label: '开始菜单', dir: resolveStartMenuDir() },
    { label: '桌面', dir: resolveDesktopDir() },
  ].filter((t) => t.dir);

  const created = [];
  for (const t of targets) {
    try {
      fs.mkdirSync(t.dir, { recursive: true });
      const link = path.join(t.dir, NAME + '.lnk');
      if (createShortcut(link, launcher, iconPath)) {
        created.push({ label: t.label, link });
        console.log(`${t.label}放了快捷方式：${link}`);
      } else {
        console.log(`${t.label}上已经有一个别的「${NAME}」，没有动它。`);
      }
    } catch {
      notes.push(`${t.label}快捷方式没放上（没有权限）。可以直接运行 ${launcher}。`);
    }
  }
  console.log(`启动入口做好了：${launcher}`);
  return { launcher, iconPath, created, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  makeWindowsApp(process.argv[2]);
}
