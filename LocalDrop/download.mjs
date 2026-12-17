import { setTimeout as delay } from 'node:timers/promises';
import { extname } from 'node:path';
import { chunkSize, digest } from './storage.mjs';

export function rejectPage(bytes, type = '') {
  const prefix = bytes.subarray(0, 4096).toString('utf8').trimStart();
  if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type) ||
      /^(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html|head|body|script|title|meta)\b/i.test(prefix)) {
    throw new Error('链接返回了网页，请在分享页下载原文件，再导入下载完成的文件');
  }
}

function checkedUrl(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('请使用 HTTPS 文件下载链接');
  if (/^(?:www\.|share\.)?icloud\.com(?:\.cn)?$/i.test(url.hostname) && /^\/(?:photos|sharedalbum)(?:\/|$)/i.test(url.pathname)) {
    throw new Error('这是 iCloud 照片分享页。请在浏览器中打开分享页，下载原件后再导入指定文件');
  }
  return url;
}

function filename(url, headers) {
  const info = headers.get('content-disposition') || '';
  const encoded = /(?:^|;)\s*filename\*=utf-8'[^']*'([^;]+)/i.exec(info);
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(info);
  let name = encoded ? decodeURIComponent(encoded[1].trim()) :
    plain ? (plain[1] ?? plain[2]).trim() : decodeURIComponent(url.pathname.split('/').pop());
  if (!extname(name)) {
    const types = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'image/jpeg': '.jpg',
      'image/png': '.png', 'image/heic': '.heic', 'model/gltf-binary': '.glb', 'application/zip': '.zip' };
    name = (name || 'LocalDrop') + (types[headers.get('content-type')?.split(';')[0]] || '');
  }
  if (/\.html?$/i.test(name)) throw new Error('请使用原文件下载链接，不能导入分享网页');
  return name;
}

class Interrupted extends Error {}

async function request(url, resume, controller, resetTimer) {
  for (let count = 0; count <= 5; count++) {
    const headers = { 'Accept-Encoding': 'identity' };
    if (url.href === resume?.url) {
      headers.Range = 'bytes=' + resume.offset + '-';
      headers['If-Range'] = resume.etag;
    }
    resetTimer();
    const response = await fetch(url, { headers, redirect: 'manual', signal: controller.signal });
    if (response.status === 200 || response.status === 206) return { response, url };
    await response.body?.cancel();
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      url = checkedUrl(location, url);
      continue;
    }
    if ([408, 429, 500, 502, 503, 504].includes(response.status)) throw new Interrupted('下载服务暂时无法连接');
    throw new Error('下载失败，HTTP ' + response.status + '，请确认链接有效且允许下载');
  }
  throw new Error('下载链接跳转次数过多');
}

export async function download(value, store, progress = () => {}) {
  const source = checkedUrl(value);
  let resume, failures = 0, furthest = 0;
  for (;;) {
    const controller = new AbortController();
    let timer;
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 90000);
    }
    try {
      const { response, url } = await request(source, resume, controller, resetTimer);
      const h = response.headers;
      const type = h.get('content-type') || '';
      rejectPage(Buffer.alloc(0), type);
      if (h.has('content-encoding') && h.get('content-encoding') !== 'identity') throw new Error('下载服务未返回原始文件字节');
      const length = Number(h.get('content-length'));
      if (!Number.isSafeInteger(length) || length <= 0) throw new Error('无法确认原文件大小，请使用带有文件长度的下载链接');
      const rawTag = h.get('etag');
      const etag = /^"[^"\r\n]*"$/.test(rawTag) ? rawTag : null;
      let offset = 0, size = length, name;
      if (response.status === 206) {
        if (!resume || etag !== resume.etag || url.href !== resume.url ||
            h.get('content-range') !== 'bytes ' + resume.offset + '-' + (resume.size - 1) + '/' + resume.size ||
            length !== resume.size - resume.offset) throw new Error('服务器返回的续传范围或文件版本不一致');
        ({ offset, size, name } = resume);
      } else {
        name = filename(url, h);
      }
      let id = digest(JSON.stringify(['https', url.href, name, size, etag]));
      clearTimeout(timer);
      let state = await store.start({ id, name, size });
      resetTimer();
      if (etag && state.path) return { path: state.path, existed: true };
      if (etag && state.offset === size) return await store.finish(id);
      if (offset > state.offset || (!resume && etag && state.offset > 0 && state.offset < size)) {
        resume = state.offset ? { offset: state.offset, size, name, etag, url: url.href } : undefined;
        continue;
      }
      resume = undefined;
      let block = Buffer.allocUnsafe(Math.min(chunkSize, size - offset));
      let used = 0;
      for await (const part of response.body) {
        resetTimer();
        for (let pos = 0; pos < part.length;) {
          if (offset === size) throw new Error('下载内容超过声明的文件大小');
          const count = Math.min(part.length - pos, block.length - used);
          block.set(part.subarray(pos, pos + count), used);
          used += count;
          pos += count;
          if (used !== block.length) continue;
          if (!offset) rejectPage(block, type);
          const hash = digest(block);
          while (offset < state.offset && state.hashes[offset / chunkSize] !== hash) {
            if (etag) throw new Error('同一文件版本的内容发生变化，已停止续传');
            const next = digest(id + ':' + offset + ':' + hash);
            clearTimeout(timer);
            state = await store.fork(id, { id: next, name, size }, offset, state.hashes);
            resetTimer();
            id = next;
          }
          if (offset >= state.offset) await store.append(id, offset, block, hash);
          offset += used;
          if (etag && offset < size && offset >= state.offset) resume = { offset, size, name, etag, url: url.href };
          progress(offset, size);
          if (offset > furthest) {
            furthest = offset;
            failures = 0;
          }
          block = Buffer.allocUnsafe(Math.min(chunkSize, size - offset));
          used = 0;
        }
      }
      if (offset !== size) throw new Interrupted('下载未完成');
      return state.path ? { path: state.path, existed: true } : await store.finish(id);
    } catch (error) {
      if (!(error instanceof Interrupted || error.name === 'AbortError' || (error instanceof TypeError && error.cause))) throw error;
      if (++failures > 5) throw new Error('多次下载中断，已保留进度，请稍后使用原链接重试', { cause: error });
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    await delay(1000 * Math.min(2 ** (failures - 1), 15));
  }
}
