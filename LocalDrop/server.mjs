import { createServer } from 'node:http';
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inbox, chunkSize, RequestError } from './storage.mjs';
import { categoryNames } from './categories.mjs';
import { qrSvg } from './qr.mjs';
import { tailscale } from './tailscale.mjs';
import { createUploadLink, verifyUploadLink } from './remote.mjs';
import { quickTunnel } from './tunnel.mjs';

const run = promisify(execFile);
const local = '127.0.0.1';
const files = new Map([
  ['/', ['index.html', 'text/html']], ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']], ['/transfer.js', ['transfer.js', 'text/javascript']],
  ['/sha256.js', ['sha256.js', 'text/javascript']],
  ['/seal.js', ['seal.js', 'text/javascript']],
]);

export function addresses(interfaces = networkInterfaces()) {
  return Object.entries(interfaces).filter(([name]) => !/^(utun|tun|tap|wg|tailscale|docker|veth|bridge|br-)/i.test(name))
    .flatMap(([, items]) => items.filter(item => item.family === 'IPv4' && !item.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)).map(item => item.address));
}

async function body(req, max) {
  if (Number(req.headers['content-length']) > max) throw new RequestError(413, '数据超过分块限制');
  const parts = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > max) throw new RequestError(413, '数据超过分块限制');
    parts.push(part);
  }
  return Buffer.concat(parts, length);
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, '请求格式不正确');
  const bytes = await body(req, 2048);
  let data;
  try { data = JSON.parse(bytes.toString()); }
  catch { throw new RequestError(400, '无法读取请求内容'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new RequestError(400, '请求内容无效');
  return data;
}

function send(res, status, data, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

export async function receive({ root = join(homedir(), 'LocalDrop'), port = 8787, lan = addresses()[0], remote,
  internet = false, openTunnel = quickTunnel } = {}) {
  const store = await inbox(root);
  const failures = new Map();
  const pin = String(randomInt(1000000)).padStart(6, '0');
  const key = randomBytes(24).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const servers = [];
  let url, remoteUrl, tunnel, link, expiry, publicOrigin;
  function revoke() {
    clearTimeout(expiry);
    link?.revoke();
    remoteUrl = null;
    tunnel?.close();
  }
  const remoteSecret = randomBytes(32);
  const remoteToken = ip => createHmac('sha256', remoteSecret).update(ip).digest('base64url');

  async function route(req, res, mode) {
    const admin = mode === 'admin';
    const viaTailscale = mode === 'tailscale';
    const external = mode === 'internet';
    if (external && !link) throw new RequestError(503, '远程接收正在启动');
    const host = external ? publicOrigin.host : req.socket.localAddress + ':' + req.socket.localPort;
    if (req.headers.host !== host && !(admin && req.headers.host === 'localhost:' + req.socket.localPort)) {
      throw new RequestError(403, '请使用接收端显示的地址');
    }
    const origin = external ? publicOrigin.origin : 'http://' + req.headers.host;
    if (req.headers.origin && req.headers.origin !== origin) throw new RequestError(403, '请求来源无效');
    const path = req.url;
    const ok = data => send(res, 200, data);
    if (req.method === 'GET' && files.has(path)) {
      const [file, type] = files.get(path);
      const content = await readFile(new URL('./public/' + file, import.meta.url), 'utf8');
      const html = path === '/' && (external || viaTailscale) ? content.replace('<html ', '<html data-' + mode + ' ') : content;
      return send(res, 200, html, type);
    }
    if (external) return ok(await link.handle(req, body));
    if (admin) {
      if (req.method === 'GET' && path === '/api/receiver') {
        const recent = await store.recent();
        return ok({ url, remoteUrl, expiresAt: link?.expiresAt, pin: url ? pin : null, root, recent, canOpen: process.platform === 'darwin' });
      }
      if (link && req.method === 'POST' && path === '/api/revoke') {
        await json(req);
        revoke();
        return ok({ revoked: true });
      }
      if (req.method === 'GET' && path === '/qr.svg' && url) return send(res, 200, qrSvg(url + '#' + key), 'image/svg+xml');
      if (req.method === 'POST' && path === '/api/open' && process.platform === 'darwin') {
        await json(req);
        await run('/usr/bin/open', [root]);
        return ok({ opened: true });
      }
    }
    if (req.method === 'POST' && path === '/api/pair') {
      const data = await json(req);
      const ip = req.socket.remoteAddress;
      if (viaTailscale) {
        if (!await remote.owns(ip)) throw new RequestError(403, '请在发送设备上使用与接收电脑相同的 Tailscale 账号');
        return ok({ token: remoteToken(ip), chunkSize });
      }
      const now = Date.now();
      const attempts = (failures.get(ip) ?? []).filter(time => time > now - 60000);
      if (data.key !== key) {
        if (attempts.length >= 6) throw new RequestError(429, '尝试次数过多，请一分钟后再试');
        if (data.pin !== pin) {
          failures.set(ip, [...attempts, now]);
          throw new RequestError(401, '配对码不正确或已过期，请查看接收端');
        }
      }
      failures.delete(ip);
      return ok({ token, chunkSize });
    }
    if (!path.startsWith('/api/upload/')) throw new RequestError(404, '页面不存在');
    const expected = viaTailscale ? remoteToken(req.socket.remoteAddress) : token;
    if (req.headers.authorization !== 'Bearer ' + expected) throw new RequestError(401, '连接已过期，请重新配对');
    if (req.method === 'POST' && path === '/api/upload/start') return ok(await store.start(await json(req)));
    const match = /^\/api\/upload\/([0-9a-f]{64})\/(chunk|finish)$/.exec(path);
    if (match && req.method === 'PUT' && match[2] === 'chunk') {
      const offset = Number(req.headers['x-offset']);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError(400, '分块位置无效');
      return ok(await store.append(match[1], offset, await body(req, chunkSize), req.headers['x-sha256']));
    }
    if (match && req.method === 'POST' && match[2] === 'finish') return ok(await store.finish(match[1]));
    throw new RequestError(404, '传输请求无效');
  }

  async function listen(address, mode, listenPort = port) {
    const server = createServer({ requestTimeout: 0, headersTimeout: 60000 }, (req, res) => {
      // Limit idle reads without imposing a deadline on a progressing upload or disk verification.
      req.setTimeout(90000);
      req.once('end', () => req.setTimeout(0));
      route(req, res, mode).catch(error => {
        if (req.aborted || res.destroyed) return;
        if (error instanceof RequestError) return send(res, error.status, { error: error.message });
        console.error(error);
        const full = error.code === 'ENOSPC';
        send(res, full ? 507 : 500, { error: full ? '接收端磁盘空间不足' : '接收端操作失败，请查看终端提示' });
      });
    });
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(listenPort, address, () => { server.off('error', fail); done(); });
    });
    servers.push(server);
    if (mode === 'admin') port = server.address().port;
    return 'http://' + address + ':' + server.address().port + '/';
  }
  const close = () => {
    revoke();
    return Promise.all(servers.splice(0).map(server => new Promise(done => {
      server.close(done);
      server.closeAllConnections();
    })));
  };
  const dashboard = await listen(local, 'admin');
  try {
    url = !internet && lan ? await listen(lan, 'lan') : null;
    if (internet) {
      const target = await listen(local, 'internet', 0);
      tunnel = await openTunnel(target);
      publicOrigin = new URL(tunnel.origin);
      link = await createUploadLink(store, publicOrigin.origin);
      await verifyUploadLink(link);
      remoteUrl = link.url;
      expiry = setTimeout(revoke, link.expiresAt - Date.now());
      tunnel.closed.then(() => {
        if (remoteUrl) {
          console.error('远程连接已断开，链接已停用。请重新启动远程接收。');
          revoke();
        }
      });
    } else remoteUrl = remote ? await listen(remote.address, 'tailscale') : null;
  }
  catch (error) { await close(); throw error; }
  return { dashboard, url, get remoteUrl() { return remoteUrl; }, expiresAt: link?.expiresAt, close };
}

async function start() {
  const root = resolve(process.env.LOCALDROP_DIR || join(homedir(), 'LocalDrop'));
  if (process.argv.includes('--latest')) {
    const [command, type, ...extra] = process.argv.slice(2);
    if (command !== '--latest' || extra.length || (type !== undefined && !categoryNames.includes(type))) {
      console.error('用法：node server.mjs --latest [分类]，分类可选 ' + categoryNames.join('、'));
      process.exitCode = 2;
      return;
    }
    const store = await inbox(root);
    const [file] = await store.recent({ type, limit: 1 });
    if (!file) {
      console.error('没有找到已归档且未改动的' + (type || '文件'));
      process.exitCode = 1;
      return;
    }
    console.log(join(root, file.path));
    return;
  }
  if (process.argv.includes('--remote')) {
    if (process.argv.includes('--public-link') || process.argv.includes('--tailscale')) {
      throw new Error('固定收件箱不能与其他远程方式同时启动');
    }
    const { startRemote } = await import('./pickup.mjs');
    return startRemote();
  }
  const lan = process.env.LOCALDROP_IP || addresses()[0];
  const port = Number(process.env.LOCALDROP_PORT || 8787);
  if (lan && !addresses().includes(lan)) throw new Error('LOCALDROP_IP 必须是本机局域网地址');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LOCALDROP_PORT 无效');
  try {
    const internet = process.argv.includes('--public-link');
    const privateRemote = process.argv.includes('--tailscale');
    if (internet && privateRemote) throw new Error('限时公网链接与 Tailscale 私网接收不能同时启动');
    const remote = privateRemote ? await tailscale() : undefined;
    const receiver = await receive({ root, lan: internet ? null : lan, port, remote, internet });
    console.log('LocalDrop  ·  本机接收页  ' + receiver.dashboard + '\n收件箱  ' + root);
    if (internet) {
      console.log('限时上传链接  ' + receiver.remoteUrl);
      console.log('有效期至  ' + new Date(receiver.expiresAt).toLocaleString('zh-CN') + '，请勿公开转发。');
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => receiver.close());
    } else {
      console.log(receiver.url ? '发送地址  ' + receiver.url : '未检测到局域网，请连接 Wi-Fi 后重新启动。');
      if (receiver.remoteUrl) console.log('Tailscale 同账号发送  ' + receiver.remoteUrl);
    }
    console.log('保持此窗口开启，按 Control + C 停止接收。');
    if (process.argv.includes('--open') && process.platform === 'darwin') {
      run('/usr/bin/open', [receiver.dashboard]).catch(error => console.error('请手动打开本机接收页', error.message));
    }
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '端口已占用，请检查已启动的 LocalDrop 或更换 LOCALDROP_PORT。' : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await start();
}
