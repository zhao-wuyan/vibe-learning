// 虚拟局域网（CIDR / 域名 / 来源 IP）校验与 EasyTier 自动识别监听测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  checkRequestAccess,
  detectEasyTier,
  formatHostForUrl,
  ipMatchesCidr,
  parseCidr,
} from '../platform.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function freePort() {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

function httpReq({ host = '127.0.0.1', port, method = 'GET', reqPath = '/__vl', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: reqPath, headers: { Connection: 'close', ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('network: IPv4 / IPv6 CIDR 与 IPv4-mapped IPv6 匹配', () => {
  const ts = parseCidr('100.64.0.0/10');
  assert.equal(ipMatchesCidr('100.64.0.12', ts), true);
  assert.equal(ipMatchesCidr('::ffff:100.127.255.1', ts), true);
  assert.equal(ipMatchesCidr('100.128.0.1', ts), false);
  assert.equal(ipMatchesCidr('192.168.1.1', ts), false);

  const v6 = parseCidr('fd7a:115c:a1e0::/48');
  assert.equal(ipMatchesCidr('fd7a:115c:a1e0::1234', v6), true);
  assert.equal(ipMatchesCidr('[fd7a:115c:a1e0::abcd]', v6), true);
  assert.equal(ipMatchesCidr('fd7a:115c:a1e1::1', v6), false);

  assert.equal(parseCidr('100.64.0.0/33'), null);
  assert.equal(parseCidr('not-an-ip/24'), null);
});

test('network: detectEasyTier 仅识别 EasyTier 网卡，忽略代理 TUN、WLAN 和 fe80 链路地址', () => {
  const mockIfaces = {
    'Karing TUN Network Adapter': [
      { address: '10.20.0.1', family: 'IPv4', internal: false, cidr: '10.20.0.1/30' },
    ],
    et_5_dtjz: [
      { address: 'fe80::16ec:b0e5:bf0a:474d', family: 'IPv6', internal: false, cidr: 'fe80::16ec:b0e5:bf0a:474d/64' },
      { address: '10.110.110.166', family: 'IPv4', internal: false, cidr: '10.110.110.166/24' },
    ],
    easytier0: [
      { address: '10.144.0.8', family: 'IPv4', internal: false, cidr: '10.144.0.8/24' },
    ],
    WLAN: [
      { address: '192.168.110.40', family: 'IPv4', internal: false, cidr: '192.168.110.40/24' },
    ],
    lo: [
      { address: '127.0.0.1', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' },
    ],
  };
  const res = detectEasyTier(mockIfaces, { useCli: false });
  assert.deepEqual(res.ips, ['10.110.110.166', '10.144.0.8']);
  assert.deepEqual(res.cidrs, ['10.110.110.0/24', '10.144.0.0/24']);
});

test('network: checkRequestAccess 严格校验来源 IP、Host 和 Origin', () => {
  // 默认仅本机
  assert.equal(checkRequestAccess({ remoteAddress: '127.0.0.1', hostHeader: '127.0.0.1:4178', method: 'GET', port: 4178 }), null);
  assert.equal(checkRequestAccess({ remoteAddress: '10.110.110.8', hostHeader: '127.0.0.1:4178', method: 'GET', port: 4178 }), 'remote');
  assert.equal(checkRequestAccess({ remoteAddress: '127.0.0.1', hostHeader: 'evil.example:4178', method: 'GET', port: 4178 }), 'host');

  // 配置 CIDR：网段内放行，网段外即使伪造 Host 也被 remote 拦住
  const cidrOpts = { port: 4178, bindHost: '0.0.0.0', trustedHosts: ['100.64.0.0/10'] };
  assert.equal(checkRequestAccess({ ...cidrOpts, remoteAddress: '::ffff:100.64.0.9', hostHeader: '100.64.0.12:4178', originHeader: 'http://100.64.0.12:4178', method: 'POST' }), null);
  assert.equal(checkRequestAccess({ ...cidrOpts, remoteAddress: '192.168.1.50', hostHeader: '127.0.0.1:4178', method: 'GET' }), 'remote');
  assert.equal(checkRequestAccess({ ...cidrOpts, remoteAddress: '100.64.0.9', hostHeader: '100.64.0.12:4178', originHeader: 'https://evil.example', method: 'POST' }), 'origin');

  // 通配域名 + 反代 HTTPS Origin
  const domainOpts = { port: 4178, bindHost: '0.0.0.0', trustedHosts: ['*.ts.net', 'vibe.local:8443'] };
  assert.equal(checkRequestAccess({ ...domainOpts, remoteAddress: '100.64.0.9', hostHeader: 'box.ts.net', originHeader: 'https://box.ts.net', method: 'POST' }), null);
  assert.equal(checkRequestAccess({ ...domainOpts, remoteAddress: '100.64.0.9', hostHeader: 'evil-ts.net:4178', method: 'GET' }), 'host');
  assert.equal(checkRequestAccess({ ...domainOpts, remoteAddress: '203.0.113.5', hostHeader: 'box.ts.net', method: 'GET' }), 'remote');
  assert.equal(checkRequestAccess({ ...domainOpts, remoteAddress: '127.0.0.1', hostHeader: 'vibe.local:8443', originHeader: 'https://vibe.local:8443', method: 'POST' }), null);
  assert.equal(checkRequestAccess({ ...domainOpts, remoteAddress: '127.0.0.1', hostHeader: 'vibe.local:4178', method: 'GET' }), 'host');
});

test('network: serve.mjs 动态读取 trustedHosts 与自动监听本机 EasyTier 虚拟 IP', { timeout: 30000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-net-'));
  const port = await freePort();
  const env = {
    ...process.env,
    VIBE_LEARNING_HOME: tmp,
    VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_NO_OPEN: '1',
  };
  const runCmd = (...args) => execFileSync(process.execPath, [path.join(HERE, 'serve.mjs'), ...args], {
    cwd: HERE, env, windowsHide: true, encoding: 'utf8', timeout: 20000,
  });

  try {
    // 先把 trustedHosts 写进 settings.json，验证动态生效与拒绝未授权 Host
    fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ trustedHosts: ['100.64.0.0/10', '*.ts.net'] }));
    runCmd();

    const okHost = await httpReq({ port, headers: { Host: `100.64.0.12:${port}` } });
    assert.equal(okHost.status, 200);
    const badHost = await httpReq({ port, headers: { Host: `evil.example:${port}` } });
    assert.equal(badHost.status, 403);
    const okProxyOrigin = await httpReq({
      port,
      method: 'POST',
      reqPath: '/api/new',
      headers: { Host: 'box.ts.net', Origin: 'https://box.ts.net', 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: '' }),
    });
    // 过了 403 校验进入业务参数检查（空问题返回 400）
    assert.equal(okProxyOrigin.status, 400);

    // 如果当前机器真的跑着 EasyTier，验证零配置直接通过 EasyTier 虚拟 IP 访问
    const liveEt = detectEasyTier();
    if (liveEt.entries.length) {
      const targetIp = liveEt.entries[0].ip;
      const etUrlHost = `${formatHostForUrl(targetIp)}:${port}`;
      const etRes = await httpReq({ host: targetIp, port, headers: { Host: etUrlHost } });
      assert.equal(etRes.status, 200, `EasyTier 虚拟 IP ${targetIp} 自动监听并放行`);
      const etPost = await httpReq({
        host: targetIp,
        port,
        method: 'POST',
        reqPath: '/api/new',
        headers: { Host: etUrlHost, Origin: `http://${etUrlHost}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: '' }),
      });
      assert.equal(etPost.status, 400, `EasyTier Origin http://${etUrlHost} 自动放行`);
    }
  } finally {
    try { runCmd('stop'); } catch { /* 已停 */ }
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
});
