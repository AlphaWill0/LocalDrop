import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sha256 } from '../public/sha256.js';
import { chunkSize } from '../storage.mjs';

test('LAN SHA-256 matches Node for offset views, padding boundaries and a full chunk', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete globalThis.crypto;
  });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  const data = Buffer.alloc(chunkSize + 7, 'localdrop');
  for (const length of [0, 1, 55, 56, 63, 64, 65, 120, chunkSize - 1, chunkSize]) {
    const bytes = data.subarray(7, 7 + length);
    const expected = createHash('sha256').update(bytes).digest('hex');
    assert.equal(await sha256(bytes), expected, 'length ' + length);
  }
});
