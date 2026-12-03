// 端到端走一遍：用 Chrome/Edge 调试协议按真实时间驱动页面。打开首页，写一句话开新项目，等回答写完，截几张图。
// 用法：node e2e.mjs <服务地址> <一句话> <截图目录> [最多等几秒]
// 会真的问一次、开一次题，花学习者的额度。用临时数据目录另起一个服务来测，见 AGENTS.md。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findBrowser } from './platform.mjs';

const [base, q, outDir, waitSec = '150'] = process.argv.slice(2);
const chrome = findBrowser();
if (!chrome) throw new Error('找不到 Chrome 或 Edge，可以用环境变量 CHROME 指定路径。');
fs.mkdirSync(outDir, { recursive: true });
const prof = fs.mkdtempSync(path.join(path.resolve(outDir), 'prof-'));
const p = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--window-size=1500,950', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let ws;
try {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let tabs;
  for (let i = 0; i < 150; i++) {
    try {
      const port = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0].trim();
      tabs = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
      if (tabs.some((t) => t.type === 'page')) break;
    } catch { /* 等待调试端口就绪 */ }
    await sleep(200);
  }
  if (!tabs?.some((t) => t.type === 'page')) throw new Error('浏览器调试端口未就绪，请检查浏览器运行权限。');
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (m) => { const o = JSON.parse(m.data); if (o.id && pend.has(o.id)) { pend.get(o.id)(o.result); pend.delete(o.id); } });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }))?.result?.value;
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.data, 'base64')); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: base + '/' });
  await sleep(1500);
  await shot('e2e-1-home');
  await ev(`(()=>{const t=document.getElementById('q');t.value=${JSON.stringify(q)};t.dispatchEvent(new Event('input'));document.getElementById('go').click();return 1})()`);
  await sleep(6000);
  console.log('url after start:', await ev('location.href'));
  await shot('e2e-2-answering');
  const t0 = Date.now();
  for (;;) {
    await sleep(3000);
    const st = await ev(`JSON.stringify({pending:!!document.getElementById('pending'),qa:document.querySelectorAll('#main .qa').length,status:document.getElementById('ask-status').textContent,title:document.title})`);
    const o = JSON.parse(st || '{}');
    if (!o.pending && o.qa > 0) { console.log('answered in', Math.round((Date.now() - t0) / 1000), 's', st); break; }
    if (Date.now() - t0 > Number(waitSec) * 1000) { await shot('e2e-timeout'); throw new Error('回答超时：' + st); }
  }
  await sleep(4000);
  await shot('e2e-3-done');
  const final = await ev(`({title:document.title,crumb:document.getElementById('crumbs').textContent,figs:document.querySelectorAll('#main .view-fig').length,starters:document.querySelectorAll('.fq').length})`);
  console.log('final:', JSON.stringify(final));
  if (!final?.figs) throw new Error('回答未生成可视化，请检查 Claude 连接或返回格式。');
} finally {
  // 让浏览器自己关掉子进程，避免 Windows 的临时配置目录被占用
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: 2147483646, method: 'Browser.close' }));
  if (p.exitCode === null) {
    const closed = new Promise((r) => p.once('exit', r));
    await Promise.race([closed, new Promise((r) => setTimeout(r, 5000))]);
    if (p.exitCode === null) { p.kill(); await closed; }
  }
  ws?.close();
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.warn('浏览器暂时占用测试目录，可稍后清理：' + prof); }
}
