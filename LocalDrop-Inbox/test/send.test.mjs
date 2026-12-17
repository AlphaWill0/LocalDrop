import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const sender = new URL('../lib/send.ts', import.meta.url);
const transfer = new URL('../lib/transfer.ts', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === sender.href && specifier === './transfer') {
      return { url: transfer.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== sender.href && url !== transfer.href) return next(url, context);
    const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' });
    return { format: 'module', source, shortCircuit: true };
  },
});
const { send } = await import(sender.href);
const { blockSize } = await import(transfer.href);
hooks.deregister();

function video(secondByte = 0) {
  const bytes = new Uint8Array(3 * blockSize + 15);
  bytes[blockSize] = secondByte;
  return new File([bytes], 'trip.MOV', { lastModified: 1 });
}

function mockInbox(t, initialOffset) {
  const starts = [], uploads = [];
  let offset = initialOffset, file;
  const receipt = () => ({ ...file, offset, status: offset === file.size ? 'ready' : 'uploading' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const id = new URL(url, 'https://example.org').searchParams.get('id');
    starts.push(id);
    file = { ...JSON.parse(init.body), id };
    return Response.json(receipt());
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'XMLHttpRequest', original);
    else delete globalThis.XMLHttpRequest;
  });
  globalThis.XMLHttpRequest = class {
    upload = {};
    status = 200;
    open(method, url) {
      const query = new URL(url, 'https://example.org').searchParams;
      assert.equal(method, 'PUT');
      assert.equal(query.get('id'), file.id);
      assert.equal(Number(query.get('offset')), offset);
    }
    setRequestHeader() {}
    abort() { this.aborted = true; this.onabort(); }
    send(bytes) {
      uploads.push(offset / blockSize);
      this.upload.onprogress({ loaded: bytes.byteLength });
      if (this.aborted) return;
      offset += bytes.byteLength;
      this.responseText = JSON.stringify(receipt());
      this.onload();
    }
  };
  return { starts, uploads };
}

test('resuming identification reads only blocks that have not been hashed', async t => {
  const file = video();
  const inbox = mockInbox(t, file.size);
  const controller = new AbortController();
  const reads = [];
  t.mock.method(file, 'slice', (start, end) => {
    reads.push(start / blockSize);
    if (reads.length === 2) controller.abort();
    return Blob.prototype.slice.call(file, start, end);
  });
  await assert.rejects(send(file, controller.signal, () => {}), { name: 'AbortError' });
  assert.deepEqual(inbox.starts, []);
  assert.deepEqual(reads.splice(0), [0, 1]);
  const result = await send(file, new AbortController().signal, () => {});
  assert.deepEqual(reads, [2, 3]);
  assert.equal(result.status, 'ready');
});

test('pausing a PUT keeps prior hashes and resumes at the last confirmed offset', async t => {
  const file = video();
  const inbox = mockInbox(t, blockSize);
  const controller = new AbortController();
  await assert.rejects(send(file, controller.signal, (label, sent, id, confirmed) => {
    if (sent === 3 * blockSize && confirmed === 2 * blockSize) controller.abort();
  }), { name: 'AbortError' });
  assert.deepEqual(inbox.uploads, [1, 2]);
  const read = t.mock.method(file, 'slice');
  const result = await send(file, new AbortController().signal, () => {});
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0] / blockSize), [2, 3]);
  assert.deepEqual(inbox.uploads, [1, 2, 2, 3]);
  assert.deepEqual(inbox.starts, [result.id, result.id]);
  assert.equal(result.offset, file.size);
});

test('history resume rejects a changed middle block before any request and accepts the original', async t => {
  const inbox = mockInbox(t, 2 * blockSize);
  const controller = new AbortController();
  let expectedId;
  await assert.rejects(send(video(), controller.signal, (label, sent, id) => {
    if (id) { expectedId = id; controller.abort(); }
  }), { name: 'AbortError' });
  assert.ok(expectedId);
  const signal = new AbortController().signal;
  await assert.rejects(send(video(1), signal, () => {}, expectedId), /原文件|不匹配|不一致/);
  assert.deepEqual(inbox.starts, []);
  assert.deepEqual(inbox.uploads, []);
  const original = video();
  const read = t.mock.method(original, 'slice');
  const result = await send(original, signal, () => {}, expectedId);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0] / blockSize), [0, 1, 2, 3, 2, 3]);
  assert.deepEqual(inbox.starts, [expectedId]);
  assert.deepEqual(inbox.uploads, [2, 3]);
  assert.equal(result.status, 'ready');
});
