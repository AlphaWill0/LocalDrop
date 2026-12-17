import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, open, rename, link, unlink, stat, lstat } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { category, day } from './categories.mjs';

export const chunkSize = 4 * 1024 * 1024;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function folder(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new RequestError(409, '请检查收件箱目录，不能使用符号链接');
  return path;
}

function validate({ name, size, id }) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' ||
      /[\\/:\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 240 ||
      !Number.isSafeInteger(size) || size < 0 || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) {
    throw new RequestError(400, '文件信息无效，请检查文件名和大小');
  }
}

async function readBlock(file, block, offset) {
  let pos = 0;
  while (pos < block.length) {
    const { bytesRead } = await file.read(block, pos, block.length - pos, offset + pos);
    if (!bytesRead) return false;
    pos += bytesRead;
  }
  return true;
}

async function recover(part, record, save) {
  const file = await open(part, 'a+', 0o600);
  try {
    const { size } = await file.stat();
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, record.offset));
    let offset = 0, count = 0;
    while (offset < record.offset && offset < record.size) {
      const length = Math.min(chunkSize, record.size - offset);
      if (offset + length > Math.min(size, record.offset)) break;
      const block = buffer.subarray(0, length);
      if (!await readBlock(file, block, offset) || digest(block) !== record.hashes[count]) break;
      offset += length;
      count++;
    }
    if (offset !== record.offset || count !== record.hashes.length) {
      record.offset = offset;
      record.hashes.length = count;
      await save(record);
    }
    if (size !== offset) await file.truncate(offset);
  } finally {
    await file.close();
  }
}

export async function inbox(root) {
  await folder(root);
  const staging = await folder(join(root, '.localdrop'));
  const busy = new Set();

  async function archived(record) {
    if (typeof record?.path !== 'string' || typeof record.name !== 'string' || record.offset !== record.size) return false;
    const parts = record.path.split('/');
    const [type, date, filename] = parts;
    if (parts.length !== 3 || type !== category(record.name) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !filename || filename.startsWith('.') || /[\\:\x00-\x1f\x7f]/.test(filename)) return false;
    try {
      if (!(await lstat(join(root, type))).isDirectory() || !(await lstat(join(root, type, date))).isDirectory()) return false;
      const file = await lstat(join(root, record.path));
      return file.isFile() && file.size === record.size && file.mtimeMs === record.mtimeMs;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
  }

  async function recent({ type, limit = 20 } = {}) {
    const records = [];
    for (const entry of await readdir(staging, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      try {
        const record = JSON.parse(await readFile(join(staging, entry.name), 'utf8'));
        if (!record?.path || (type && (typeof record.name !== 'string' || category(record.name) !== type))) continue;
        const { name, path, size, offset, mtimeMs, savedAt } = record;
        const time = savedAt ?? mtimeMs;
        if (Number.isFinite(time)) records.push({ name, path, size, offset, mtimeMs, time });
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        if (!(error instanceof SyntaxError)) throw error;
        console.warn('跳过无法解析的收件记录', entry.name);
      }
    }
    records.sort((a, b) => b.time - a.time);
    const files = [];
    for (const record of records) {
      if (!await archived(record)) continue;
      const { path, size, time } = record;
      files.push({ path, size, time });
      if (files.length === limit) break;
    }
    return files;
  }

  async function locked(id, operation) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new RequestError(400, '传输编号无效');
    if (busy.has(id)) throw new RequestError(423, '正在写入，请稍后重试');
    busy.add(id);
    try {
      const meta = join(staging, id + '.json');
      const part = join(staging, id + '.part');
      let record;
      try {
        record = JSON.parse(await readFile(meta, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      async function save(value) {
        await writeFile(meta + '.tmp', JSON.stringify(value), { mode: 0o600 });
        await rename(meta + '.tmp', meta);
      }
      return await operation(record, part, save);
    } finally {
      busy.delete(id);
    }
  }

  async function start(info) {
    validate(info);
    const { id, size, name } = info;
    return locked(id, async (record, part, save) => {
      if (record && (record.name !== name || record.size !== size)) throw new RequestError(409, '文件信息不一致');
      if (record?.path) {
        if (await archived(record)) return record;
        record = null;
      }
      if (record) {
        await recover(part, record, save);
      } else {
        record = { name, size, offset: 0, hashes: [] };
        await unlink(part).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await writeFile(part, '', { flag: 'wx', mode: 0o600 });
        await save(record);
      }
      return record;
    });
  }

  function append(id, offset, bytes, hash) {
    return locked(id, async (record, part, save) => {
      if (!record) throw new RequestError(404, '请重新选择文件');
      if (record.path || offset !== record.offset) throw new RequestError(409, '上传进度已变化');
      if (!bytes.length || bytes.length !== Math.min(chunkSize, record.size - offset)) {
        throw new RequestError(400, '分块长度不正确');
      }
      if (digest(bytes) !== hash) throw new RequestError(422, '传输校验失败');
      const file = await open(part, 'r+');
      try {
        await file.truncate(offset);
        let written = 0;
        while (written < bytes.length) {
          const { bytesWritten } = await file.write(bytes, written, bytes.length - written, offset + written);
          if (!bytesWritten) throw new Error('No data was written');
          written += bytesWritten;
        }
        await file.datasync();
      } finally {
        await file.close();
      }
      record.offset += bytes.length;
      record.hashes.push(hash);
      await save(record);
      return { offset: record.offset };
    });
  }

  async function fork(sourceId, info, offset, hashes) {
    const target = await start(info);
    for (let i = 0; i * chunkSize < Math.min(target.offset, offset); i++) {
      if (target.hashes[i] !== hashes[i]) throw new RequestError(409, '已保存的文件前缀不一致');
    }
    if (target.offset >= offset) return target;
    // Copy only the prefix verified against the current response. append rechecks each local block.
    return locked(sourceId, async (source, part) => {
      if (!source || source.offset < offset) throw new RequestError(409, '原文件进度已变化');
      const file = await open(source.path ? join(root, source.path) : part, 'r');
      try {
        const block = Buffer.allocUnsafe(chunkSize);
        while (target.offset < offset) {
          if (!await readBlock(file, block, target.offset)) throw new RequestError(409, '原文件内容不完整');
          const hash = hashes[target.offset / chunkSize];
          await append(info.id, target.offset, block, hash);
          target.hashes.push(hash);
          target.offset += block.length;
        }
        return target;
      } finally {
        await file.close();
      }
    });
  }

  function finish(id) {
    return locked(id, async (record, part, save) => {
      if (!record) throw new RequestError(404, '请重新选择文件');
      if (record.path) return { path: record.path };
      if (record.offset !== record.size || (await stat(part)).size !== record.size) {
        throw new RequestError(409, '尚有分块未传完');
      }
      const type = category(record.name);
      const date = day();
      const dir = await folder(join(await folder(join(root, type)), date));
      const { name, ext } = parse(record.name.replace(/^\.+/, '_'));
      // A hard link publishes the complete file atomically and never replaces a namesake.
      const source = await stat(part);
      for (let n = 1; ; n++) {
        const filename = name + (n === 1 ? '' : ' (' + n + ')') + ext;
        try {
          await link(part, join(dir, filename));
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          const existing = await lstat(join(dir, filename));
          if (existing.dev !== source.dev || existing.ino !== source.ino) continue;
        }
        record.path = [type, date, filename].join('/');
        record.mtimeMs = source.mtimeMs;
        record.savedAt = Date.now();
        await save(record);
        await unlink(part);
        return { path: record.path };
      }
    });
  }
  return { start, append, finish, fork, recent };
}
