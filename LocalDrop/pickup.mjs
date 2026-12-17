import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chunkSize, digest, inbox } from './storage.mjs';

export function siteClient(origin, token) {
  const endpoint = new URL('/api/transfers', origin);
  if (endpoint.origin !== origin || endpoint.username || endpoint.password ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && !token))) {
    throw new Error('请提供私有收件箱的 HTTPS 站点地址');
  }
  if (endpoint.protocol === 'https:' && !token) throw new Error('缺少私有站点的取件凭据');
  return async function request(query, method = 'GET', data) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(180000),
      headers: { 'X-LocalDrop': '1', ...(token && { 'OAI-Sites-Authorization': 'Bearer ' + token }),
        ...(data && { 'Content-Type': 'application/json' }) },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('取件请求失败，HTTP ' + response.status);
    }
    if (query.offset !== undefined) {
      const hash = response.headers.get('X-SHA256');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > chunkSize || digest(bytes) !== hash) throw new Error('取件分块校验失败');
      return { bytes, hash };
    }
    return response.json();
  };
}

export async function collect(item, request, store) {
  const { id, name, size } = item;
  if (item.status !== 'ready' || item.offset !== size || !/^[a-f0-9]{64}$/.test(id)) throw new Error('取件记录无效');
  const localId = digest('LocalDrop Sites:' + id);
  const state = await store.start({ id: localId, name, size });
  const hashes = state.hashes.slice();
  let offset = state.offset;
  while (offset < size) {
    const { bytes, hash } = await request({ id, offset });
    const next = await store.append(localId, offset, bytes, hash);
    offset = next.offset;
    hashes.push(hash);
  }
  if (digest(JSON.stringify([name, size, hashes])) !== id) throw new Error('文件校验失败，保留云端副本');
  const { path } = await store.finish(localId);
  await request({ id, action: 'saved' }, 'POST', { path });
  await cleanup(id, request);
  return path;
}

async function cleanup(id, request) {
  while ((await request({ id, action: 'clean' }, 'DELETE')).more) continue;
}

export async function collectPending(request, store) {
  const items = await request({ action: 'pending' });
  if (!Array.isArray(items)) throw new Error('无法读取取件队列');
  const failures = [];
  for (const item of items) {
    try {
      if (item.status === 'saved') await cleanup(item.id, request);
      else await collect(item, request, store);
    } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, '部分文件尚未取回或清理');
  return items.length;
}

export async function watch(origin, token, root = resolve(process.env.LOCALDROP_DIR || join(homedir(), 'LocalDrop'))) {
  const request = siteClient(origin, token);
  const store = await inbox(root);
  let backoff = 0;
  let connected = false;
  for (;;) {
    try {
      const count = await collectPending(request, store);
      if (!connected) console.log('已连接私有收件箱，正在自动取件。');
      else if (backoff) console.log('取件连接已恢复');
      connected = true;
      backoff = 0;
      if (!count) await delay(15000);
    } catch (error) {
      const cause = error instanceof AggregateError ? error.errors[0] : error;
      console.error('取件未完成，将自动重试。', cause.message, cause.cause?.code ?? '');
      backoff = Math.min(120, backoff ? backoff * 2 : 5);
      await delay(backoff * 1000);
    }
  }
}

export async function startRemote() {
  const origin = process.env.LOCALDROP_SITE;
  if (!origin && process.platform === 'darwin') {
    const { startInstalled } = await import('./service.mjs');
    return startInstalled();
  }
  if (!origin) throw new Error('请先配置 LOCALDROP_SITE 私有收件箱网址，详见 README。');
  if (process.stdin.isTTY) throw new Error('请通过标准输入提供站点取件凭据，详见 README。');
  let token = '';
  for await (const chunk of process.stdin) token += chunk;
  await watch(origin, token.trim());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startRemote();
}
