// Vibe Learning OMP 子进程守卫扩展：由 serve.mjs 以 --no-tools --tools <白名单> --trusted-extension 加载。
// omp 19.2 起 --no-tools 不许带扩展，serve.mjs 碰到会自动不加载守卫（只剩 --tools 白名单），见 serve.mjs ompGuardBlocked。
// 职责：
//   1. 禁止执行命令与子代理（bash / shell / eval / task / exec / python 等）
//   2. 写文件（write / edit）严格限制在 <项目>/files/** 内（解析符号链接与 .. 逃逸）
//   3. 读文件（read / grep / glob / find / ls）：
//      - 遇到 URL（http/https/file/ftp/data）时，仅在 allowWeb === true 时放行
//      - 未开启 readAnywhere 时，严格限制在项目目录（cwd）和 topic.json 的 sources 目录内
//   4. 联网搜索（web_search / fetch / web_fetch）仅在 allowWeb === true 时放行
//   5. 环境变量 VIBE_LEARNING_GUARD_CONFIG 缺失或非法时默认 fail-closed（全部拒绝）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
const BANNED_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'powershell', 'cmd', 'eval', 'task', 'exec', 'python', 'run_code', 'computer', 'browser']);
const WRITE_TOOLS = new Set(['write', 'edit', 'ast_edit', 'patch', 'delete', 'rm', 'mv']);
const READ_TOOLS = new Set(['read', 'grep', 'glob', 'find', 'ls', 'list']);
const WEB_TOOLS = new Set(['web_search', 'websearch', 'fetch', 'web_fetch', 'webfetch', 'search']);
const URL_RE = /^(?:https?|file|ftp|data):/i;

export function isUrlTarget(value) {
  return typeof value === 'string' && URL_RE.test(value.trim());
}

export function expandHome(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (/^~[\\/]/.test(trimmed)) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

// 解析目标路径的真实规范路径：对于尚不存在的目标文件/子目录，沿父目录向上找到最近存在的祖先调用 realpathSync，
// 再拼回剩余段，确保符号链接与 .. 路径穿越无法绕过目录前缀校验。
export function canonicalizePath(targetPath, cwd = process.cwd()) {
  const expanded = expandHome(targetPath);
  if (!expanded) return '';
  const resolved = path.resolve(cwd || process.cwd(), expanded);
  const tail = [];
  let current = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathWithin(candidatePath, allowedRoots, cwd = process.cwd()) {
  if (!candidatePath || !Array.isArray(allowedRoots) || !allowedRoots.length) return false;
  const candidate = canonicalizePath(candidatePath, cwd);
  if (!candidate) return false;
  const normCandidate = IS_WIN ? candidate.toLowerCase() : candidate;
  for (const rawRoot of allowedRoots) {
    if (!rawRoot) continue;
    const root = canonicalizePath(rawRoot, cwd);
    if (!root) continue;
    const normRoot = IS_WIN ? root.toLowerCase() : root;
    const rel = path.relative(normRoot, normCandidate);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  }
  return false;
}

export function normalizeGuardConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cwd = typeof raw.cwd === 'string' && raw.cwd.trim() ? canonicalizePath(raw.cwd) : '';
  if (!cwd) return null;
  const filesDir = typeof raw.filesDir === 'string' && raw.filesDir.trim()
    ? canonicalizePath(raw.filesDir, cwd)
    : canonicalizePath(path.join(cwd, 'files'), cwd);
  const sourceDirs = Array.isArray(raw.sourceDirs)
    ? raw.sourceDirs
      .filter((d) => typeof d === 'string' && d.trim())
      .map((d) => canonicalizePath(d, cwd))
      .filter(Boolean)
    : [];
  const allowedTools = Array.isArray(raw.allowedTools)
    ? new Set(raw.allowedTools.map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean))
    : new Set();
  return {
    cwd,
    filesDir,
    sourceDirs,
    readAnywhere: raw.readAnywhere === true,
    allowWrite: raw.allowWrite === true,
    allowWeb: raw.allowWeb === true,
    allowedTools,
  };
}

function extractPathsFromInput(input) {
  if (!input || typeof input !== 'object') return [];
  const candidates = [];
  const keys = ['file_path', 'path', 'filePath', 'target', 'target_file', 'dir', 'directory', 'cwd', 'root'];
  for (const key of keys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) candidates.push(val.trim());
    else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) candidates.push(item.trim());
      }
    }
  }
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) {
      if (typeof item === 'string' && item.trim()) candidates.push(item.trim());
    }
  }
  // glob/grep 的 pattern 若写成绝对路径或含 ..，一并纳入检查
  if (typeof input.pattern === 'string') {
    const pat = input.pattern.trim();
    if (pat && (path.isAbsolute(pat) || pat.startsWith('~') || pat.includes('..'))) {
      const staticPart = pat.split(/[*?[{]/)[0];
      if (staticPart) candidates.push(staticPart);
    }
  }
  return candidates;
}

function extractUrlsFromInput(input) {
  if (!input || typeof input !== 'object') return [];
  const urls = [];
  for (const key of ['url', 'uri', 'href', 'path', 'file_path', 'filePath', 'target']) {
    const val = input[key];
    if (isUrlTarget(val)) urls.push(val.trim());
  }
  return urls;
}

export function evaluateToolCall(event, rawConfig) {
  const config = rawConfig && rawConfig.allowedTools instanceof Set
    ? rawConfig
    : normalizeGuardConfig(rawConfig);
  if (!config) {
    return { block: true, reason: 'Vibe Learning guard configuration is missing or invalid (fail-closed).' };
  }

  const toolName = String(event?.toolName ?? event?.name ?? '').trim().toLowerCase();
  const input = (event?.input && typeof event.input === 'object')
    ? event.input
    : ((event?.args && typeof event.args === 'object') ? event.args : {});

  if (!toolName || BANNED_TOOLS.has(toolName)) {
    return { block: true, reason: `Tool "${toolName || 'unknown'}" is disabled in Vibe Learning.` };
  }
  if (config.allowedTools.size > 0 && !config.allowedTools.has(toolName)) {
    return { block: true, reason: `Tool "${toolName}" is not in the allowed tool list for this mode.` };
  }

  // 1. 联网工具
  if (WEB_TOOLS.has(toolName)) {
    if (!config.allowWeb) {
      return { block: true, reason: 'Web search/fetch is disabled in the current tool mode.' };
    }
    return undefined;
  }

  // 2. 写文件工具：只准写 <项目>/files/**，缺路径时 fail-closed
  if (WRITE_TOOLS.has(toolName)) {
    if (!config.allowWrite) {
      return { block: true, reason: 'File writing is disabled in the current tool mode.' };
    }
    const targets = extractPathsFromInput(input);
    if (!targets.length) {
      return { block: true, reason: `Tool "${toolName}" requires an explicit target path inside files/.` };
    }
    for (const target of targets) {
      if (isUrlTarget(target) || !isPathWithin(target, [config.filesDir], config.cwd)) {
        return { block: true, reason: `Writing outside the topic files/ directory is blocked: ${target}` };
      }
    }
    return undefined;
  }

  // 3. 读与搜索工具：URL 检查 + 项目目录/sources 目录限制
  if (READ_TOOLS.has(toolName)) {
    const urls = extractUrlsFromInput(input);
    if (urls.length) {
      for (const u of urls) {
        if (/^file:/i.test(u)) {
          return { block: true, reason: `file:// URL access is blocked: ${u}` };
        }
        if (!config.allowWeb) {
          return { block: true, reason: `Reading remote URLs is disabled in local-only mode: ${u}` };
        }
      }
      return undefined;
    }
    if (!config.readAnywhere) {
      const allowedReadRoots = [config.cwd, ...config.sourceDirs];
      const targets = extractPathsFromInput(input);
      // 没有传路径时默认作用于工作目录（cwd），已属于允许范围；传了路径则逐一校验
      for (const target of targets) {
        if (!isPathWithin(target, allowedReadRoots, config.cwd)) {
          return { block: true, reason: `Reading outside the topic directory and configured sources is blocked: ${target}` };
        }
      }
    }
    return undefined;
  }

  return undefined;
}

export default function ompGuard(pi) {
  let config = null;
  try {
    const raw = process.env.VIBE_LEARNING_GUARD_CONFIG;
    if (raw) config = normalizeGuardConfig(JSON.parse(raw));
  } catch {
    config = null;
  }
  if (pi && typeof pi.on === 'function') {
    pi.on('tool_call', (event) => evaluateToolCall(event, config));
  }
}
