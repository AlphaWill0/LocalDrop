import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collect, collectPending, siteClient } from '../pickup.mjs';
import { chunkSize, digest, inbox } from '../storage.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-pickup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, store: await inbox(root) };
}

function transfer(name, ...parts) {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const id = digest(JSON.stringify([name, size, parts.map(digest)]));
  return { id, name, size, offset: size, status: 'ready' };
}

test('pickup resumes a video after restart, saves before acknowledging, and drains all cleanup pages', async t => {
  const { root, store } = await setup(t);
  const parts = [Buffer.alloc(chunkSize, 3), Buffer.from('end')];
  const item = transfer('旅行.MOV', ...parts);
  const offsets = [];
  let pages = 0, savedPath;
  async function request({ id, offset, action }, method, data) {
    assert.equal(id, item.id);
    if (action === 'saved') {
      assert.equal(method, 'POST');
      assert.match(data.path, /^视频\/\d{4}-\d{2}-\d{2}\/旅行\.MOV$/);
      assert.deepEqual(await readFile(join(root, data.path)), Buffer.concat(parts));
      savedPath = data.path;
      return { saved: true };
    }
    if (action === 'clean') {
      assert.equal(method, 'DELETE');
      assert.ok(savedPath);
      return { more: ++pages < 3 };
    }
    offsets.push(offset);
    if (offsets.length === 2) throw new Error('offline');
    const bytes = parts[offset / chunkSize];
    return { bytes, hash: digest(bytes) };
  }
  await assert.rejects(collect(item, request, store), /offline/);
  assert.equal(savedPath, undefined);
  const path = await collect(item, request, await inbox(root));
  assert.equal(path, savedPath);
  assert.deepEqual(offsets, [0, chunkSize, chunkSize]);
  assert.equal(pages, 3);
});

test('a lost receipt retries without fetching or publishing the model twice', async t => {
  const { root, store } = await setup(t);
  const bytes = Buffer.from('model');
  const item = transfer('chair.glb', bytes);
  let reads = 0, receipts = 0, cleanups = 0;
  async function request({ action }) {
    if (action === 'saved') {
      if (++receipts === 1) throw new Error('receipt lost');
      return { saved: true };
    }
    if (action === 'clean') {
      cleanups++;
      return { more: false };
    }
    reads++;
    return { bytes, hash: digest(bytes) };
  }
  await assert.rejects(collect(item, request, store), /receipt lost/);
  assert.equal(cleanups, 0);
  const path = await collect(item, request, await inbox(root));
  assert.match(path, /^3D模型\//);
  assert.deepEqual(await readdir(dirname(join(root, path))), ['chair.glb']);
  assert.deepEqual([reads, receipts, cleanups], [1, 2, 1]);
});

test('a mismatched file stays unacknowledged while other transfers and unfinished cleanup proceed', async t => {
  const { root, store } = await setup(t);
  const invalid = transfer('bad.mp4', Buffer.from('A'));
  const empty = transfer('empty.txt');
  const saved = { ...transfer('saved.jpg', Buffer.from('image')), status: 'saved' };
  const actions = [];
  async function request({ id, action }, method, data) {
    if (action === 'pending') return [invalid, saved, empty];
    if (!action) {
      assert.equal(id, invalid.id);
      const bytes = Buffer.from('B');
      return { bytes, hash: digest(bytes) };
    }
    actions.push([action, id]);
    if (action === 'saved') {
      assert.equal((await readFile(join(root, data.path))).length, 0);
      return { saved: true };
    }
    return { more: false };
  }
  await assert.rejects(collectPending(request, store), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 1);
    assert.match(error.errors[0].message, /文件校验失败/);
    return true;
  });
  assert.deepEqual(actions, [['clean', saved.id], ['saved', empty.id], ['clean', empty.id]]);
  assert.ok(!(await readdir(root)).includes('视频'));
});

test('the pickup client rejects insecure origins and invalid chunk checksums', async t => {
  assert.throws(() => siteClient('http://example.test', 'test'), /HTTPS/);
  assert.throws(() => siteClient('http://127.0.0.1:8787', 'test'), /HTTPS/);
  assert.throws(() => siteClient('https://example.test', ''), /凭据/);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://example.test');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['OAI-Sites-Authorization'], 'Bearer test');
    return new Response('wrong', { headers: { 'X-SHA256': digest('right') } });
  });
  const request = siteClient('https://example.test', 'test');
  await assert.rejects(request({ id: digest('file'), offset: 0 }), /分块校验失败/);
});
