// 系统差异与网络访问边界集中在这里：
//   1. 找 Claude Code、处理隔离参数与连接环境
//   2. 打开浏览器、找 Chrome/Edge、清理子进程和文件锁
//   3. 监听地址、IPv4/IPv6 CIDR 与可信虚拟局域网（Host / Origin / 来源 IP）校验
// 提示词始终走 stdin，不经 cmd.exe 或 shell 拼接参数。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';

export function powershellExe() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function hasLinuxDesktop(env = process.env) {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function formatHostForUrl(host) {
  const h = String(host || '127.0.0.1').replace(/^\[|\]$/g, '');
  return h.includes(':') ? `[${h}]` : h;
}

// ---------- 可信虚拟局域网校验 ----------

export function normalizeIp(raw) {
  if (!raw) return '';
  let s = String(raw).trim().replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  return s.toLowerCase();
}

function ipv4ToInt(ip) {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function ipv6ToBigInt(ip) {
  if (!net.isIPv6(ip)) return null;
  // 展开末尾 IPv4 混合写法（如 ::ffff:10.0.0.1 或 fe80::10.0.0.1）
  let s = ip.toLowerCase();
  const lastColon = s.lastIndexOf(':');
  if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(s.slice(lastColon + 1));
    if (v4 === null) return null;
    s = s.slice(0, lastColon + 1) + ((v4 >>> 16).toString(16)) + ':' + ((v4 & 0xffff).toString(16));
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out = (out << 16n) | BigInt(parseInt(g, 16));
  }
  return out;
}

export function parseCidr(spec) {
  const s = String(spec || '').trim();
  const slash = s.indexOf('/');
  if (slash < 0) return null;
  const ip = normalizeIp(s.slice(0, slash));
  const prefixStr = s.slice(slash + 1);
  if (!/^\d+$/.test(prefixStr)) return null;
  const prefix = Number(prefixStr);
  if (net.isIPv4(ip)) {
    if (prefix < 0 || prefix > 32) return null;
    const base = ipv4ToInt(ip);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return { family: 4, base: (base & mask) >>> 0, mask, prefix };
  }
  if (net.isIPv6(ip)) {
    if (prefix < 0 || prefix > 128) return null;
    const base = ipv6ToBigInt(ip);
    const shift = BigInt(128 - prefix);
    const mask = prefix === 0 ? 0n : (((1n << 128n) - 1n) >> shift) << shift;
    return { family: 6, base: base & mask, mask, prefix };
  }
  return null;
}

export function ipMatchesCidr(rawIp, cidr) {
  const ip = normalizeIp(rawIp);
  if (!cidr || !ip) return false;
  if (cidr.family === 4) {
    const v = ipv4ToInt(ip);
    return v !== null && ((v & cidr.mask) >>> 0) === cidr.base;
  }
  const v = ipv6ToBigInt(ip);
  return v !== null && (v & cidr.mask) === cidr.base;
}

const LOOPBACK_CIDRS = ['127.0.0.0/8', '::1/128'].map(parseCidr);
// 常见私网与虚拟局域网段：RFC1918、CGNAT/Tailscale（100.64.0.0/10）、链路本地、IPv6 ULA（fc00::/7）
const LINK_LOCAL_CIDRS = ['169.254.0.0/16', 'fe80::/10'].map(parseCidr);
const PRIVATE_VLAN_CIDRS = [
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  '169.254.0.0/16',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
].map(parseCidr);

export function isLoopbackIp(rawIp) {
  return LOOPBACK_CIDRS.some((c) => ipMatchesCidr(rawIp, c));
}

export function isLinkLocalIp(rawIp) {
  return LINK_LOCAL_CIDRS.some((c) => ipMatchesCidr(rawIp, c));
}

export function isPrivateOrVlanIp(rawIp) {
  return PRIVATE_VLAN_CIDRS.some((c) => ipMatchesCidr(rawIp, c));
}

function intToIpv4(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function bigIntToIpv6(n) {
  const parts = [];
  for (let i = 7; i >= 0; i--) parts.push(((n >> BigInt(i * 16)) & 0xffffn).toString(16));
  return parts.join(':');
}

export function networkCidr(rawCidr) {
  const parsed = parseCidr(rawCidr);
  if (!parsed) return null;
  const baseStr = parsed.family === 4 ? intToIpv4(parsed.base) : bigIntToIpv6(parsed.base);
  return `${baseStr}/${parsed.prefix}`;
}

const EASYTIER_IFACE_RE = /(?:easytier|^et_|^et\d+$)/i;
let easyTierCache = { at: 0, value: null };

// 自动识别本机 EasyTier 虚拟网卡（如 Windows/Linux 的 et_5_dtjz、et0、easytier0）及其网段；
// Linux/Mac 若使用默认 tun0，且已安装 easytier-cli，再补读一次 `easytier-cli node`。
// 显式传入 interfaces 时跳过缓存和 CLI，供单元测试使用。
export function detectEasyTier(interfaces, { useCli = true } = {}) {
  if (!interfaces && easyTierCache.value && Date.now() - easyTierCache.at < 5000) {
    return easyTierCache.value;
  }
  const ifaces = interfaces || os.networkInterfaces();
  const entries = [];
  const seenIp = new Set();
  const seenCidr = new Set();

  const addEntry = (iface, ipRaw, cidrRaw) => {
    const ip = normalizeIp(ipRaw);
    if (!ip || !net.isIP(ip) || isLoopbackIp(ip) || isLinkLocalIp(ip)) return;
    const netCidr = networkCidr(cidrRaw) || (net.isIPv4(ip) ? `${ip}/32` : `${ip}/128`);
    if (!seenIp.has(ip)) {
      seenIp.add(ip);
      entries.push({ iface, ip, cidr: netCidr });
    }
    seenCidr.add(netCidr);
  };

  for (const [name, list] of Object.entries(ifaces || {})) {
    if (!EASYTIER_IFACE_RE.test(name) || !Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal) continue;
      addEntry(name, info.address, info.cidr);
    }
  }

  // Linux/Mac 上 EasyTier 可能用默认 tun0/utunX，未命中网卡名时尝试读取本机 easytier-cli node
  if (!interfaces && useCli && !IS_WIN && !entries.length) {
    try {
      const out = execFileSync('easytier-cli', ['node'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000 });
      const m = /Virtual\s+IP\s*[│|:]\s*([0-9a-fA-F.:]+)(?:\/(\d+))?/i.exec(out);
      if (m) addEntry('easytier-cli', m[1], m[2] ? `${m[1]}/${m[2]}` : '');
    } catch { /* 未装 easytier-cli 或未运行 */ }
  }

  const result = {
    entries,
    ips: entries.map((e) => e.ip),
    cidrs: [...seenCidr],
  };
  if (!interfaces) easyTierCache = { at: Date.now(), value: result };
  return result;
}

function splitHostPort(raw) {
  const s = String(raw || '').trim();
  if (!s || /[\s/@\\]/.test(s)) return null;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    const hostname = normalizeIp(s.slice(1, end));
    const rest = s.slice(end + 1);
    if (!rest) return { hostname, port: '' };
    if (!/^:\d+$/.test(rest)) return null;
    return { hostname, port: rest.slice(1) };
  }
  if (net.isIPv6(s)) return { hostname: normalizeIp(s), port: '' };
  const idx = s.lastIndexOf(':');
  if (idx >= 0 && !s.slice(0, idx).includes(':')) {
    const port = s.slice(idx + 1);
    if (!/^\d+$/.test(port)) return null;
    return { hostname: normalizeIp(s.slice(0, idx)), port };
  }
  return { hostname: normalizeIp(s), port: '' };
}

export function parseTrustedList(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function compileTrustedRules(entries, bindHost) {
  const rawList = [...parseTrustedList(entries)];
  const bh = normalizeIp(bindHost);
  if (bh && bh !== '0.0.0.0' && bh !== '::' && bh !== 'localhost' && !isLoopbackIp(bh)) {
    rawList.push(bh);
  }
  const rules = [];
  for (const item of rawList) {
    if (item.includes('/')) {
      const cidr = parseCidr(item);
      if (cidr) rules.push({ kind: 'cidr', cidr, port: '' });
      continue;
    }
    const hp = splitHostPort(item);
    if (!hp || !hp.hostname) continue;
    if (hp.hostname.startsWith('*.') && hp.hostname.length > 2) {
      rules.push({ kind: 'wildcard', suffix: hp.hostname.slice(1), port: hp.port });
    } else if (net.isIP(hp.hostname)) {
      rules.push({ kind: 'ip', ip: hp.hostname, port: hp.port });
    } else {
      rules.push({ kind: 'host', host: hp.hostname, port: hp.port });
    }
  }
  return rules;
}

function hostMatchesRule(hostname, port, rule, serverPort, allowDefaultHttpPort) {
  const portOk = rule.port
    ? port === rule.port
    : port === String(serverPort) || (allowDefaultHttpPort && (port === '' || port === '80' || port === '443'));
  if (!portOk) return false;
  if (rule.kind === 'cidr') return ipMatchesCidr(hostname, rule.cidr);
  if (rule.kind === 'ip') return hostname === rule.ip;
  if (rule.kind === 'host') return hostname === rule.host;
  if (rule.kind === 'wildcard') return hostname.length > rule.suffix.length && hostname.endsWith(rule.suffix);
  return false;
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || isLoopbackIp(hostname);
}

// 统一校验一次 HTTP 请求的来源 IP、Host 头与（非 GET 时的）Origin 头。
// 返回 null 表示放行，否则返回错误码（'remote' | 'host' | 'origin'）。
export function checkRequestAccess({ remoteAddress, hostHeader, originHeader, method, port, bindHost = '127.0.0.1', trustedHosts = [] }) {
  const rules = compileTrustedRules(trustedHosts, bindHost);
  const remoteIp = normalizeIp(remoteAddress);
  const hasCidrRule = rules.some((r) => r.kind === 'cidr');
  const hasAnyTrust = rules.length > 0;

  // 1. 来源 TCP IP 校验：默认只允许本机回环；配置了 CIDR 时严格限定在回环或指定网段内；
  //    仅配置具体 IP/域名时，只放行回环、显式 IP 或私网/虚拟局域网段（挡住公网来源）。
  if (remoteIp && !isLoopbackIp(remoteIp)) {
    if (!hasAnyTrust) return 'remote';
    const explicitMatch = rules.some((r) =>
      (r.kind === 'cidr' && ipMatchesCidr(remoteIp, r.cidr)) || (r.kind === 'ip' && remoteIp === r.ip),
    );
    if (hasCidrRule) {
      if (!explicitMatch) return 'remote';
    } else if (!explicitMatch && !isPrivateOrVlanIp(remoteIp)) {
      return 'remote';
    }
  }

  // 2. Host 头校验：防 DNS 重绑定
  const hp = splitHostPort(hostHeader);
  if (!hp || !hp.hostname) return 'host';
  const hostAllowed = (isLoopbackHost(hp.hostname) && hp.port === String(port))
    || rules.some((r) => hostMatchesRule(hp.hostname, hp.port, r, port, true));
  if (!hostAllowed) return 'host';

  // 3. 非 GET 请求校验 Origin：防跨站伪造请求
  if (method !== 'GET') {
    if (!originHeader) return 'origin';
    let u;
    try { u = new URL(originHeader); } catch { return 'origin'; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'origin';
    const oh = normalizeIp(u.hostname);
    const op = u.port || (u.protocol === 'https:' ? '443' : '80');
    const originAllowed = (u.protocol === 'http:' && isLoopbackHost(oh) && op === String(port))
      || rules.some((r) => hostMatchesRule(oh, op, r, port, true));
    if (!originAllowed) return 'origin';
  }
  return null;
}

// ---------- Claude Code 发现与隔离 ----------

function pathEntries(env) {
  const key = IS_WIN ? Object.keys(env).find((k) => k.toLowerCase() === 'path') : 'PATH';
  const raw = key ? env[key] : '';
  return String(raw || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
}

// 解析 npm / pnpm / yarn / Volta 等在 Windows 上生成的 .cmd 包装脚本，找到真正要交给 node 执行的 .js 入口。
function resolveCmdShim(shimPath, standardRelPath = path.join('node_modules', '@anthropic-ai', 'claude-code', 'cli.js')) {
  const dir = path.dirname(shimPath);
  if (standardRelPath) {
    const standard = path.join(dir, standardRelPath);
    if (isFile(standard)) return standard;
  }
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
          '/usr/bin/claude',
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
      const cli = resolveCmdShim(file, path.join('node_modules', '@anthropic-ai', 'claude-code', 'cli.js'));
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

// ---------- OMP（oh-my-pi）发现与双后端解析 ----------

export function ompCommand(env = process.env) {
  const override = env.VIBE_LEARNING_OMP;
  const dirs = pathEntries(env);
  const candidates = override
    ? [override]
    : IS_WIN
      ? [
          ...dirs.flatMap((d) => [path.join(d, 'omp.exe'), path.join(d, 'omp.cmd')]),
          env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'mise', 'shims', 'omp.exe') : '',
          path.join(os.homedir(), '.local', 'bin', 'omp.exe'),
          path.join(os.homedir(), '.bun', 'bin', 'omp.exe'),
          env.APPDATA ? path.join(env.APPDATA, 'npm', 'omp.cmd') : '',
        ].filter(Boolean)
      : [
          ...dirs.map((d) => path.join(d, 'omp')),
          path.join(os.homedir(), '.local', 'bin', 'omp'),
          path.join(os.homedir(), '.bun', 'bin', 'omp'),
          path.join(os.homedir(), '.local', 'share', 'mise', 'shims', 'omp'),
          '/opt/homebrew/bin/omp',
          '/usr/local/bin/omp',
          '/usr/bin/omp',
        ];

  const seen = new Set();
  for (const file of candidates) {
    const norm = IS_WIN ? file.toLowerCase() : file;
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (!isFile(file)) continue;
    if (/\.(?:c|m)?js$/i.test(file)) return { file: process.execPath, args: [file] };
    if (IS_WIN && /\.(?:cmd|bat)$/i.test(file)) {
      const cli = resolveCmdShim(file, path.join('node_modules', '@oh-my-pi', 'pi-coding-agent', 'dist', 'cli.js'));
      if (cli) return { file: process.execPath, args: [cli] };
      if (override) {
        const e = new Error(`VIBE_LEARNING_OMP 指向的脚本找不到对应的入口脚本：${file}`);
        e.code = 'ENOENT';
        throw e;
      }
      continue;
    }
    return { file, args: [] };
  }
  const e = new Error(IS_WIN
    ? '找不到可运行的 OMP（omp 命令）。请先安装 oh-my-pi，或用环境变量 VIBE_LEARNING_OMP 指定 omp.exe 的完整路径。'
    : '找不到可运行的 OMP（omp 命令）。请先安装 oh-my-pi，或用环境变量 VIBE_LEARNING_OMP 指定可执行文件路径。');
  e.code = 'ENOENT';
  throw e;
}

export function spawnOmp(args, options = {}) {
  const command = ompCommand(options.env);
  return spawn(command.file, [...command.args, ...args], { ...options, windowsHide: true });
}

export function ompSync(args, options = {}) {
  const command = ompCommand(options.env);
  return execFileSync(command.file, [...command.args, ...args], { windowsHide: true, ...options });
}

export function ompExec(args, options = {}) {
  const command = ompCommand(options.env);
  return new Promise((resolve, reject) => {
    execFile(
      command.file,
      [...command.args, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 10 * 1024 * 1024, ...options },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

export function detectAvailableBackends(env = process.env) {
  let omp = false;
  let claude = false;
  try { ompCommand(env); omp = true; } catch { /* 未安装 */ }
  try { claudeCommand(env); claude = true; } catch { /* 未安装 */ }
  return { omp, claude };
}

export function resolveBackend(preference = 'auto', env = process.env) {
  const pref = String(preference || 'auto').trim().toLowerCase();
  if (pref === 'omp') {
    ompCommand(env);
    return 'omp';
  }
  if (pref === 'claude') {
    claudeCommand(env);
    return 'claude';
  }
  // auto：OMP 优先，未安装 OMP 时自动回退 Claude Code
  try {
    ompCommand(env);
    return 'omp';
  } catch { /* 继续尝试 claude */ }
  try {
    claudeCommand(env);
    return 'claude';
  } catch {
    const e = new Error('找不到 OMP（omp）或 Claude Code（claude）命令。请先安装任一 CLI 并登录后再试。');
    e.code = 'ENOENT';
    throw e;
  }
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

// ---------- 浏览器、子进程与文件移动 ----------

export function openBrowser(url, extraAllowedHosts = []) {
  if (process.env.VIBE_LEARNING_NO_OPEN) return;
  if (IS_LINUX && !hasLinuxDesktop()) {
    console.log('当前没有图形桌面，请在浏览器里打开：' + url);
    return;
  }
  if (IS_WIN) {
    // 只打开本机或配置好的学习页地址；用 EncodedCommand 避开 cmd 对 &、% 等字符的展开
    const u = new URL(url);
    const host = normalizeIp(u.hostname);
    const extra = new Set(extraAllowedHosts.map((h) => normalizeIp(h)).filter(Boolean));
    if (u.protocol !== 'http:' || (!isLoopbackHost(host) && !extra.has(host))) {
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
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean).find((f) => fs.existsSync(f));
}

export function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN && child.pid) {
    // Windows 上直接 kill 只结束父进程；用 taskkill /T 一起清掉子进程，避免残留进程锁住项目目录
    const tk = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const fallback = () => { if (child.exitCode === null) { try { child.kill(); } catch { /* 已退出 */ } } };
    const p = spawn(tk, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    p.on('error', fallback);
    p.on('close', (code) => { if (code !== 0) fallback(); });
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
