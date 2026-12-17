import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { receive } from '../server.mjs';
import { chunkSize, digest, inbox } from '../storage.mjs';
import { encryptedRequest, request, upload } from '../public/transfer.js';
import { invitation } from '../public/seal.js';

test('recent files survive restarts and reflect external archives, edits and removals', async t => {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-recent-'));
  let receiver;
  t.after(async () => {
    await receiver?.close();
    await rm(root, { recursive: true, force: true });
  });
  const other = await inbox(root);
  async function save(name) {
    const id = digest(name);
    await other.start({ name, id, size: 0 });
    const { path } = await other.finish(id);
    return path;
  }
  const recent = async () => (await (await fetch(receiver.dashboard + 'api/receiver')).json()).recent;
  receiver = await receive({ root, port: 0, lan: null });
  const first = await save('first.mov');
  const before = await recent();
  assert.deepEqual(before.map(file => file.path), [first]);
  await receiver.close();
  receiver = await receive({ root, port: 0, lan: null });
  assert.deepEqual(await recent(), before);
  await other.start({ name: 'partial.mov', id: digest('partial'), size: 1 });
  const second = await save('second.glb');
  assert.deepEqual((await recent()).map(file => file.path), [second, first]);
  await writeFile(join(root, first), 'edited');
  await rm(join(root, second));
  assert.deepEqual(await recent(), []);
});

test('recent files include legacy records and cap the list after excluding invalid paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await inbox(root);
  const paths = [];
  for (let i = 0; i <= 20; i++) {
    const name = i + '.mov';
    const id = digest(name);
    await store.start({ name, id, size: 0 });
    const { path } = await store.finish(id);
    paths.unshift(path);
    const meta = join(root, '.localdrop', id + '.json');
    const record = JSON.parse(await readFile(meta, 'utf8'));
    if (i === 20) delete record.savedAt;
    else record.savedAt = i + 1;
    await writeFile(meta, JSON.stringify(record));
    if (i === 20) {
      const invalid = { ...record, path: '../' + path, savedAt: Date.now() + 1000 };
      await writeFile(join(root, '.localdrop', digest('invalid') + '.json'), JSON.stringify(invalid));
    }
  }
  assert.deepEqual((await store.recent()).map(file => file.path), paths.slice(0, 20));
});

test('--latest finds the last intact file of a type beyond the dashboard list', async t => {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-latest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await inbox(root);
  const server = fileURLToPath(new URL('../server.mjs', import.meta.url));
  const latest = (...args) => promisify(execFile)(process.execPath, [server, '--latest', ...args], {
    env: { ...process.env, LOCALDROP_DIR: root }, timeout: 5000,
  });
  let time = 0;
  t.mock.method(Date, 'now', () => ++time);
  async function save(name) {
    const id = digest(name + time);
    await store.start({ name, id, size: 0 });
    return join(root, (await store.finish(id)).path);
  }
  const first = await save('旅行.MOV');
  const second = await save('旅行.MOV');
  let photo;
  for (let i = 0; i < 20; i++) photo = await save(i + '.heic');
  await store.start({ name: 'partial.mov', id: digest('partial'), size: 1 });
  assert.equal((await latest()).stdout.trim(), photo);
  assert.equal((await latest('视频')).stdout.trim(), second);
  await rm(second);
  assert.equal((await latest('视频')).stdout.trim(), first);
  await writeFile(first, 'modified');
  await assert.rejects(latest('视频'), { code: 1, stdout: '', stderr: /没有找到/ });
  await assert.rejects(latest('错误分类'), { code: 2, stdout: '', stderr: /用法/ });
});

test('slow browser uploads stay alive on progress and time out when bytes stop advancing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'XMLHttpRequest', original);
    else delete globalThis.XMLHttpRequest;
  });
  let active;
  globalThis.XMLHttpRequest = class {
    upload = {};
    open() {}
    setRequestHeader() {}
    send() { active = this; }
    abort() { this.onabort(new Event('abort')); }
  };
  const progress = [];
  const send = () => request('/chunk', { bytes: new Uint8Array(6), progress: n => progress.push(n) });
  const slow = send();
  for (let loaded = 1; loaded <= 6; loaded++) {
    t.mock.timers.tick(60000);
    active.upload.onprogress({ loaded });
  }
  active.status = 200;
  active.responseText = '{"offset":6}';
  active.onload();
  assert.deepEqual(await slow, { offset: 6 });
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6]);

  const stalled = send();
  active.upload.onprogress({ loaded: 1 });
  t.mock.timers.tick(60000);
  active.upload.onprogress({ loaded: 1 });
  t.mock.timers.tick(30001);
  await assert.rejects(stalled, { status: 0 });
});

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-test-'));
  const network = globalThis.fetch;
  let receiver, session;
  const puts = [];
  t.after(async () => {
    await receiver?.close();
    await rm(root, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const response = await network(new URL(path, receiver.url || receiver.dashboard), options);
    if (options.method === 'PUT') {
      puts.push([Number(options.headers['X-Offset']), options.body.byteLength]);
      if (client.dropReply) {
        client.dropReply = false;
        await response.arrayBuffer();
        throw new TypeError('Lost acknowledgement');
      }
    }
    return response;
  });
  const client = {
    puts,
    async restart() {
      await receiver?.close();
      receiver = await receive({ root, port: 0 });
      const { pin } = await (await network(receiver.dashboard + 'api/receiver')).json();
      if (!pin) return false;
      session = await request('/api/pair', { data: { pin } });
      return true;
    },
    send(file, controller = new AbortController(), update = () => {}) {
      return upload(file, session, controller.signal, update);
    },
    read: path => readFile(join(root, path)),
  };
  if (!await client.restart()) {
    t.skip('No private IPv4 interface available');
    return;
  }
  return client;
}

test('after re-pairing, only missing bytes cross the network', async t => {
  const client = await setup(t);
  if (!client) return;
  const bytes = Buffer.alloc(3 * chunkSize + 777, 0x5a);
  bytes[chunkSize] = 1;
  bytes[2 * chunkSize] = 2;
  const file = new File([bytes], '影片.MOV');
  const controller = new AbortController();
  await assert.rejects(client.send(file, controller, (_, n) => {
    if (n === 2 * chunkSize) controller.abort();
  }), { name: 'AbortError' });
  assert.deepEqual(client.puts, [[0, chunkSize], [chunkSize, chunkSize]]);
  await client.restart();
  client.puts.length = 0;
  const { path } = await client.send(new File([bytes], file.name));
  assert.deepEqual(client.puts, [[2 * chunkSize, chunkSize], [3 * chunkSize, 777]]);
  assert.ok(path.startsWith('视频/'));
  assert.equal(digest(await client.read(path)), digest(bytes));
});

test('a new encrypted link resumes an interrupted video after the old link is revoked', async t => {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-link-'));
  let receiver, origin, chunks = 0;
  t.after(async () => {
    await receiver?.close();
    await rm(root, { recursive: true, force: true });
  });
  const network = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (path, options) => {
    if (options?.method === 'PUT') chunks++;
    return network(new URL(path, origin), options);
  });
  async function connect() {
    receiver = await receive({ root, port: 0, internet: true, openTunnel(target) {
      origin = new URL(target).origin;
      return { origin, close() {}, closed: new Promise(() => {}) };
    } });
    const cipher = await invitation(new URL(receiver.remoteUrl).hash.slice(1));
    return { cipher, ...await encryptedRequest(cipher, '/api/pair', {}) };
  }

  const bytes = Buffer.alloc(chunkSize + 77, 0x42);
  bytes.fill(0x71, chunkSize);
  const file = new File([bytes], 'sample.mov');
  const first = await connect();
  const controller = new AbortController();
  await assert.rejects(upload(file, first, controller.signal, (_, offset) => {
    if (offset === chunkSize) controller.abort();
  }, true), { name: 'AbortError' });
  assert.equal(chunks, 1);
  await request(receiver.dashboard + 'api/revoke', { data: {} });
  assert.equal(receiver.remoteUrl, null);
  await assert.rejects(encryptedRequest(first.cipher, '/api/pair', {}), { status: 410 });
  await receiver.close();

  const next = await connect();
  const send = () => upload(file, next, new AbortController().signal, () => {}, true);
  const { path } = await send();
  assert.equal(digest(await readFile(join(root, path))), digest(bytes));
  assert.deepEqual(await send(), { path, existed: true });
  assert.equal(chunks, 2);
});

test('lost acknowledgement does not duplicate an accepted chunk', async t => {
  const client = await setup(t);
  if (!client) return;
  const bytes = Buffer.alloc(chunkSize + 31, 0x47);
  client.dropReply = true;
  const { path } = await client.send(new File([bytes], '模型.glb'));
  assert.deepEqual(client.puts, [[0, chunkSize], [chunkSize, 31]]);
  assert.ok(path.startsWith('3D模型/'));
  assert.equal(digest(await client.read(path)), digest(bytes));
});

test('matching samples do not conflate different files or overwrite a namesake', async t => {
  const client = await setup(t);
  if (!client) return;
  const a = Buffer.alloc(256 * 1024, 7);
  const b = Buffer.from(a);
  b[b.length / 2]++;
  const send = bytes => client.send(new File([bytes], '照片.HEIC'));
  const first = await send(a);
  const second = await send(b);
  assert.ok(first.path.startsWith('图片/'));
  assert.ok(second.path.endsWith('/照片 (2).HEIC'));
  assert.deepEqual(await client.read(first.path), a);
  assert.deepEqual(await client.read(second.path), b);
  assert.deepEqual(await send(b), { path: second.path, existed: true });
  assert.equal(client.puts.length, 2);
});
