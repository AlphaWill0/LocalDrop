import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chunkSize, digest, inbox } from './storage.mjs';
import { download, rejectPage } from './download.mjs';
import { importPhotos, isPhotosLink } from './icloud.mjs';

export async function importFile(path, store, name = basename(path)) {
  if (/\.(?:download|crdownload|part|partial|tmp|html?)$/i.test(name)) {
    throw new Error('请选择已经下载完成的原文件');
  }
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    const { size, mtimeMs, ctimeMs } = before;
    if (!before.isFile() || !size) throw new Error('请选择非空的普通文件');
    async function read(offset, length) {
      const bytes = Buffer.allocUnsafe(Math.min(length, size - offset));
      let pos = 0;
      while (pos < bytes.length) {
        const { bytesRead } = await file.read(bytes, pos, bytes.length - pos, offset + pos);
        if (!bytesRead) throw new Error('读取时源文件发生变化，请在下载完成后重试');
        pos += bytesRead;
      }
      return bytes;
    }
    const sample = 64 * 1024;
    const head = await read(0, sample);
    rejectPage(head);
    const tail = size > sample ? await read(size - sample, sample) : head;
    let id = digest(JSON.stringify(['local', name, size, digest(head), digest(tail)]));
    let state = await store.start({ id, name, size });
    for (let offset = 0; offset < size; offset += chunkSize) {
      const bytes = await read(offset, chunkSize);
      const hash = digest(bytes);
      const index = offset / chunkSize;
      if (offset < state.offset && state.hashes[index] !== hash) {
        id = digest(id + ':' + index + ':' + hash);
        state = await store.start({ id, name, size });
        offset = -chunkSize;
        continue;
      }
      if (offset >= state.offset) await store.append(id, offset, bytes, hash);
    }
    const after = await file.stat();
    if (size !== after.size || mtimeMs !== after.mtimeMs || ctimeMs !== after.ctimeMs) {
      throw new Error('读取时源文件发生变化，请在下载完成后重试');
    }
    return state.path ? { path: state.path, existed: true } : store.finish(id);
  } finally {
    await file.close();
  }
}

export async function importItem(item, store, report = () => {}) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) return [await importFile(resolve(item), store)];
  const url = new URL(item);
  if (isPhotosLink(url)) {
    return importPhotos(url, (path, name) => importFile(path, store, name), report);
  }
  return [await download(url, store)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.env.LOCALDROP_DIR || join(homedir(), 'LocalDrop'));
  try {
    const args = process.argv.slice(2);
    if (args.length === 0 && !process.stdin.isTTY) {
      process.stdin.setEncoding('utf8');
      let input = '';
      for await (const part of process.stdin) input += part;
      args.push(...input.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
    }
    if (!args.length) throw new Error('用法：node import.mjs <HTTPS 下载链接或本地文件路径> …');
    const store = await inbox(root);
    for (const item of args) {
      const results = await importItem(item, store, message => console.error(message));
      for (const saved of results) {
        console.log((saved.existed ? '已在收件箱  ' : '已归档  ') + join(root, saved.path));
      }
    }
  } catch (error) {
    console.error('收件失败：' + error.message);
    process.exitCode = 1;
  }
}
