import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ompGuard, {
  canonicalizePath,
  evaluateToolCall,
  isPathWithin,
  isUrlTarget,
  normalizeGuardConfig,
} from '../omp-guard.mjs';

function mkWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-omp-guard-'));
  const topicDir = path.join(root, 'topic-a');
  const filesDir = path.join(topicDir, 'files');
  const sourceDir = path.join(root, 'allowed-src');
  const outsideDir = path.join(root, 'secret');
  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(topicDir, 'topic.json'), '{}');
  fs.writeFileSync(path.join(sourceDir, 'readme.md'), 'ok');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret');
  return { root, topicDir, filesDir, sourceDir, outsideDir };
}

test('omp-guard: write/edit confinement to topic files/ directory and fail-closed checks', () => {
  const { root, topicDir, filesDir, sourceDir, outsideDir } = mkWorkspace();
  try {
    const cfg = normalizeGuardConfig({
      cwd: topicDir,
      filesDir,
      sourceDirs: [sourceDir],
      readAnywhere: false,
      allowWrite: true,
      allowWeb: true,
      allowedTools: ['read', 'grep', 'glob', 'web_search', 'write', 'edit'],
    });

    // Allowed writes inside files/ (existing or nested non-existent)
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: 'files/notes.md' } }, cfg), undefined);
    assert.equal(evaluateToolCall({ toolName: 'write', input: { file_path: path.join(filesDir, 'sub', 'deep.md') } }, cfg), undefined);
    assert.equal(evaluateToolCall({ toolName: 'edit', input: { path: './files/notes.md' } }, cfg), undefined);

    // Blocked writes outside files/ (including topic.json, .. traversal, sourceDir, outsideDir)
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: 'topic.json' } }, cfg)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: 'files/../topic.json' } }, cfg)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'edit', input: { path: path.join(sourceDir, 'readme.md') } }, cfg)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: path.join(outsideDir, 'pwn.txt') } }, cfg)?.block, true);

    // Fail-closed when write/edit omits path argument
    assert.equal(evaluateToolCall({ toolName: 'write', input: {} }, cfg)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'edit', input: {} }, cfg)?.block, true);

    // Blocked when allowWrite=false
    const readOnlyCfg = normalizeGuardConfig({
      cwd: topicDir,
      filesDir,
      sourceDirs: [sourceDir],
      readAnywhere: false,
      allowWrite: false,
      allowWeb: true,
      allowedTools: ['read', 'grep', 'glob', 'web_search', 'write'],
    });
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: 'files/a.md' } }, readOnlyCfg)?.block, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('omp-guard: blocks symlink escape out of files/ directory', (t) => {
  const { root, topicDir, filesDir, outsideDir } = mkWorkspace();
  try {
    const linkPath = path.join(filesDir, 'escape-link');
    try {
      fs.symlinkSync(outsideDir, linkPath, 'junction');
    } catch {
      t.skip('OS does not allow creating symlinks/junctions in temp directory');
      return;
    }
    const cfg = normalizeGuardConfig({
      cwd: topicDir,
      filesDir,
      sourceDirs: [],
      readAnywhere: false,
      allowWrite: true,
      allowWeb: true,
      allowedTools: ['read', 'write', 'edit'],
    });
    assert.equal(evaluateToolCall({ toolName: 'write', input: { path: path.join(linkPath, 'evil.md') } }, cfg)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: path.join(linkPath, 'secret.txt') } }, cfg)?.block, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('omp-guard: read/grep/glob confinement, readAnywhere, URL gating, and banned tools', () => {
  const { root, topicDir, filesDir, sourceDir, outsideDir } = mkWorkspace();
  try {
    const narrowLocal = normalizeGuardConfig({
      cwd: topicDir,
      filesDir,
      sourceDirs: [sourceDir],
      readAnywhere: false,
      allowWrite: false,
      allowWeb: false,
      allowedTools: ['read', 'grep', 'glob'],
    });

    // Topic & sourceDirs allowed; outside blocked
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: 'topic.json' } }, narrowLocal), undefined);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: path.join(sourceDir, 'readme.md') } }, narrowLocal), undefined);
    assert.equal(evaluateToolCall({ toolName: 'grep', input: { path: sourceDir, pattern: 'ok' } }, narrowLocal), undefined);
    assert.equal(evaluateToolCall({ toolName: 'glob', input: { path: topicDir, pattern: '**/*.md' } }, narrowLocal), undefined);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: path.join(outsideDir, 'secret.txt') } }, narrowLocal)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'grep', input: { path: outsideDir, pattern: 'secret' } }, narrowLocal)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'glob', input: { pattern: path.join(outsideDir, '*.txt') } }, narrowLocal)?.block, true);

    // URL blocked when allowWeb=false; web_search blocked when not in allowlist or allowWeb=false
    assert.equal(isUrlTarget('https://example.com/docs'), true);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: 'https://example.com/docs' } }, narrowLocal)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'web_search', input: { query: 'test' } }, narrowLocal)?.block, true);

    // Wide + web enabled
    const wideWeb = normalizeGuardConfig({
      cwd: topicDir,
      filesDir,
      sourceDirs: [sourceDir],
      readAnywhere: true,
      allowWrite: true,
      allowWeb: true,
      allowedTools: ['read', 'grep', 'glob', 'web_search', 'write', 'edit'],
    });
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: path.join(outsideDir, 'secret.txt') } }, wideWeb), undefined);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: 'https://example.com/docs' } }, wideWeb), undefined);
    assert.equal(evaluateToolCall({ toolName: 'read', input: { path: 'file:///etc/passwd' } }, wideWeb)?.block, true);
    assert.equal(evaluateToolCall({ toolName: 'web_search', input: { query: 'test' } }, wideWeb), undefined);

    // Banned tools always blocked even if readAnywhere=true
    for (const banned of ['bash', 'eval', 'task', 'shell', 'exec', 'python']) {
      assert.equal(evaluateToolCall({ toolName: banned, input: { command: 'whoami' } }, wideWeb)?.block, true);
    }

    // Filesystem root path safety check
    const fsRoot = path.parse(topicDir).root;
    assert.equal(isPathWithin(topicDir, [fsRoot], topicDir), true);
    assert.equal(canonicalizePath(topicDir, topicDir), fs.realpathSync(topicDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('omp-guard: default export fails closed when VIBE_LEARNING_GUARD_CONFIG is missing or invalid', () => {
  const prev = process.env.VIBE_LEARNING_GUARD_CONFIG;
  try {
    delete process.env.VIBE_LEARNING_GUARD_CONFIG;
    let handler;
    ompGuard({ on: (ev, fn) => { if (ev === 'tool_call') handler = fn; } });
    assert.equal(typeof handler, 'function');
    assert.equal(handler({ toolName: 'read', input: { path: 'topic.json' } })?.block, true);

    process.env.VIBE_LEARNING_GUARD_CONFIG = '{broken-json';
    ompGuard({ on: (ev, fn) => { if (ev === 'tool_call') handler = fn; } });
    assert.equal(handler({ toolName: 'read', input: { path: 'topic.json' } })?.block, true);
  } finally {
    if (prev === undefined) delete process.env.VIBE_LEARNING_GUARD_CONFIG;
    else process.env.VIBE_LEARNING_GUARD_CONFIG = prev;
  }
});
