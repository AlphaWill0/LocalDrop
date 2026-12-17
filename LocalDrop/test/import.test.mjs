import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { download } from '../download.mjs';
import { importFile } from '../import.mjs';
import { chunkSize, digest, inbox } from '../storage.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'localdrop-import-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'inbox');
  return { root, store: await inbox(root), dir };
}

const url = 'https://example.org/download';

test('unversioned replacements preserve each distinct file and deduplicate repeat downloads', async t => {
  const { root } = await setup(t);
  const bytes = Buffer.alloc(chunkSize + 41, 'file-test');
  const saved = new Map();
  const get = t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {
    headers: { 'Content-Length': bytes.length, 'Content-Type': 'video/mp4' },
  }));
  for (const [first, second] of [[0, 0], [0, 1], [0, 1], [0, 2], [0, 2], [1, 2], [1, 2], [1, 3], [0, 0]]) {
    bytes[0] = first;
    bytes[chunkSize] = second;
    const hash = digest(bytes);
    const before = get.mock.callCount();
    const result = await download(url, await inbox(root));
    assert.equal(get.mock.callCount() - before, 1);
    if (saved.has(hash)) {
      assert.deepEqual(result, { path: saved.get(hash), existed: true });
    } else {
      assert.ok(!result.existed);
      saved.set(hash, result.path);
    }
  }
  for (const [hash, path] of saved) assert.equal(digest(await readFile(join(root, path))), hash);
});

test('two interrupted versions of an unversioned link retain independent progress', async t => {
  const { root } = await setup(t);
  const bytes = Buffer.alloc(2 * chunkSize + 37, 0x31);
  const get = t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {
    headers: { 'Content-Length': bytes.length, 'Content-Type': 'video/mp4' },
  }));
  for (const version of [1, 2]) {
    bytes[chunkSize] = version;
    await assert.rejects(download(url, await inbox(root), offset => {
      if (offset === 2 * chunkSize) throw new Error('pause');
    }), /pause/);
  }
  assert.deepEqual(await readdir(root), ['.localdrop']);
  const saved = [];
  for (const version of [2, 1]) {
    bytes[chunkSize] = version;
    const store = await inbox(root);
    const append = t.mock.method(store, 'append');
    const { path } = await download(url, store);
    assert.deepEqual(append.mock.calls.map(call => call.arguments[1]), [2 * chunkSize]);
    saved.push([path, digest(bytes)]);
  }
  assert.equal(get.mock.callCount(), 4);
  for (const [path, hash] of saved) assert.equal(digest(await readFile(join(root, path))), hash);
});

test('an interrupted video download resumes at the last complete block and only publishes once', async t => {
  const { root, store } = await setup(t);
  const bytes = Buffer.alloc(chunkSize + 37, 0x31);
  bytes.fill(0x67, chunkSize);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    requests.push([headers.Range, headers['If-Range']]);
    const responseHeaders = {
      'Content-Disposition': "attachment; filename*=UTF-8''%E5%BD%B1%E7%89%87.MOV",
      'Content-Length': bytes.length, ETag: '"original"',
    };
    if (headers.Range) {
      assert.deepEqual(await readdir(root), ['.localdrop']);
      return new Response(bytes.subarray(chunkSize), { status: 206, headers: {
        ...responseHeaders, 'Content-Length': bytes.length - chunkSize,
        'Content-Range': 'bytes ' + chunkSize + '-' + (bytes.length - 1) + '/' + bytes.length,
      } });
    }
    return new Response(requests.length === 1 ? bytes.subarray(0, chunkSize + 9) : bytes,
      { headers: responseHeaders });
  });
  const { path } = await download(url, store);
  assert.deepEqual(requests, [[undefined, undefined], ['bytes=' + chunkSize + '-', '"original"']]);
  assert.match(path, /^视频\/\d{4}-\d{2}-\d{2}\/影片\.MOV$/);
  assert.equal(digest(await readFile(join(root, path))), digest(bytes));
  assert.deepEqual(await download(url, await inbox(root)), { path, existed: true });
});

for (const version of ['same', 'replaced', 'inconsistent']) {
  test('a full response to a range request handles a ' + version + ' video version', async t => {
    const { root, store } = await setup(t);
    const original = Buffer.alloc(chunkSize + 37, 2);
    const replacement = Buffer.alloc(original.length, 5);
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
      requests.push([headers.Range, headers['If-Range']]);
      assert.ok(requests.length <= 3, 'the server ignored Range, do not request it again');
      const changed = headers.Range && version !== 'same';
      return new Response(changed ? replacement : original, { headers: {
        'Content-Length': original.length, ETag: changed && version === 'replaced' ? '"v2"' : '"v1"',
      } });
    });
    await assert.rejects(download(url, store, () => { throw new Error('pause'); }), /pause/);
    const restarted = await inbox(root);
    const append = t.mock.method(restarted, 'append');
    if (version === 'inconsistent') {
      await assert.rejects(download(url, restarted), /同一文件版本的内容发生变化/);
      assert.equal(append.mock.callCount(), 0);
      assert.deepEqual(await readdir(root), ['.localdrop']);
    } else {
      const { path } = await download(url, restarted);
      assert.equal(digest(await readFile(join(root, path))), digest(version === 'same' ? original : replacement));
      assert.deepEqual(append.mock.calls.map(call => call.arguments[1]), version === 'same' ? [chunkSize] : [0, chunkSize]);
    }
    assert.deepEqual(requests, [[undefined, undefined], [undefined, undefined], ['bytes=' + chunkSize + '-', '"v1"']]);
  });
}

test('a fully staged video with the same strong ETag is archived without reading the body again', async t => {
  const { root, store } = await setup(t);
  const bytes = Buffer.alloc(chunkSize + 23, 29);
  const headers = { 'Content-Length': bytes.length, 'Content-Type': 'video/mp4', ETag: '"v1"' };
  const get = t.mock.method(globalThis, 'fetch', async () => new Response(bytes, { headers }));
  await assert.rejects(download(url, store, (offset, size) => {
    if (offset === size) throw new Error('pause');
  }), /pause/);
  assert.deepEqual(await readdir(root), ['.localdrop']);
  const retry = new Response(bytes, { headers });
  get.mock.mockImplementation(async () => retry);
  const { path } = await download(url, await inbox(root));
  assert.equal(retry.bodyUsed, false);
  assert.equal(digest(await readFile(join(root, path))), digest(bytes));
});

for (const damage of ['overwritten', 'truncated', 'changed during range request']) {
  test('resume keeps the intact prefix when the second block is ' + damage, async t => {
    const { root, store } = await setup(t);
    const bytes = Buffer.alloc(2 * chunkSize + 41, 42);
    const ranges = [];
    const staging = join(root, '.localdrop');
    async function damagePart() {
      const part = join(staging, (await readdir(staging)).find(name => name.endsWith('.part')));
      const saved = await readFile(part);
      if (damage === 'truncated') await writeFile(part, saved.subarray(0, chunkSize + 5));
      else {
        saved[chunkSize + 2]++;
        await writeFile(part, saved);
      }
    }
    t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
      const h = { ETag: '"original"', 'Content-Length': bytes.length };
      if (!headers.Range) return new Response(bytes, { headers: h });
      assert.equal(headers['If-Range'], h.ETag);
      const from = Number(headers.Range.slice(6, -1));
      ranges.push(from);
      if (damage === 'changed during range request' && ranges.length === 1) await damagePart();
      return new Response(bytes.subarray(from), { status: 206, headers: {
        ...h, 'Content-Length': bytes.length - from,
        'Content-Range': 'bytes ' + from + '-' + (bytes.length - 1) + '/' + bytes.length,
      } });
    });
    await assert.rejects(download(url, store, offset => {
      if (offset === 2 * chunkSize) throw new Error('pause');
    }), /pause/);
    if (damage !== 'changed during range request') await damagePart();
    const { path } = await download(url, await inbox(root));
    assert.deepEqual(ranges, damage === 'changed during range request' ? [2 * chunkSize, chunkSize] : [chunkSize]);
    assert.equal(digest(await readFile(join(root, path))), digest(bytes));
  });
}

test('missing staging data restarts the download without requesting a stale range', async t => {
  const { root, store } = await setup(t);
  const bytes = Buffer.alloc(chunkSize + 41, 42);
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    assert.equal(headers.Range, undefined);
    return new Response(bytes, { headers: { ETag: '"original"', 'Content-Length': bytes.length } });
  });
  await assert.rejects(download(url, store, () => { throw new Error('pause'); }), /pause/);
  const staging = join(root, '.localdrop');
  await rm(join(staging, (await readdir(staging)).find(name => name.endsWith('.part'))));
  const { path } = await download(url, await inbox(root));
  assert.equal(digest(await readFile(join(root, path))), digest(bytes));
});

test('a redirected video only resumes at the original address and restarts when the address changes', async t => {
  const { root, store } = await setup(t);
  const first = Buffer.alloc(chunkSize + 41, 1);
  const second = Buffer.alloc(first.length, 2);
  const requests = [];
  let redirects = 0;
  t.mock.method(globalThis, 'fetch', async (source, { headers }) => {
    requests.push([source.href, headers.Range, headers['If-Range']]);
    if (source.href === url) {
      const version = ++redirects < 3 ? 1 : 2;
      return new Response(null, { status: 302, headers: { Location: url + '.mp4?v=' + version } });
    }
    const bytes = source.search === '?v=1' ? first : second;
    return new Response(bytes, { headers: { 'Content-Length': bytes.length, ETag: '"same"' } });
  });
  await assert.rejects(download(url, store, () => { throw new Error('pause'); }), /pause/);
  const { path } = await download(url, await inbox(root));
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.slice(-2), [[url, undefined, undefined], [url + '.mp4?v=2', undefined, undefined]]);
  assert.equal(digest(await readFile(join(root, path))), digest(second));
});

test('a resumed response for another version cannot be joined to an earlier partial file', async t => {
  const { root, store } = await setup(t);
  const size = chunkSize + 1;
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => headers.Range
    ? new Response('x', { status: 206, headers: {
      'Content-Length': 1, ETag: '"changed"', 'Content-Range': 'bytes ' + chunkSize + '-' + chunkSize + '/' + size,
    } })
    : new Response(Buffer.alloc(size), { headers: { 'Content-Length': size, ETag: '"original"' } }));
  await assert.rejects(download(url, store, () => { throw new Error('pause'); }), /pause/);
  await assert.rejects(download(url, await inbox(root)), /版本|续传/);
  assert.deepEqual(await readdir(root), ['.localdrop']);
});

test('HTML previews are rejected even if the name and MIME type suggest video', async t => {
  const { dir, root, store } = await setup(t);
  const html = Buffer.from('  <!-- preview -->\n<!doctype html><title>Download</title>');
  const path = join(dir, 'preview.mp4');
  await writeFile(path, html);
  await assert.rejects(importFile(path, store), /网页/);
  t.mock.method(globalThis, 'fetch', async () => new Response(html, {
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': html.length },
  }));
  await assert.rejects(download(url, store), /网页/);
  assert.deepEqual(await readdir(root), ['.localdrop']);
});

test('local imports preserve the source and distinguish matching samples with different content', async t => {
  const { dir, root, store } = await setup(t);
  const source = join(dir, '模型.glb');
  const first = Buffer.alloc(256 * 1024, 9);
  const second = Buffer.from(first);
  second[second.length / 2]++;
  await writeFile(source, first);
  const saved = await importFile(source, store);
  await writeFile(source, second);
  const other = await importFile(source, store);
  assert.ok(saved.path.startsWith('3D模型/'));
  assert.ok(other.path.endsWith('/模型 (2).glb'));
  assert.deepEqual(await readFile(join(root, saved.path)), first);
  assert.deepEqual(await readFile(join(root, other.path)), second);
  assert.deepEqual(await readFile(source), second);
  assert.deepEqual(await importFile(source, store), { path: other.path, existed: true });
});
