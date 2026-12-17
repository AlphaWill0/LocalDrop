import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserEngine, isPhotosLink, receivePhotos } from '../icloud.mjs';
import { importFile } from '../import.mjs';
import { chunkSize, digest, inbox } from '../storage.mjs';

test('only Apple photo sharing URLs are routed to the browser', () => {
  for (const link of ['https://www.icloud.com/photos/#sample', 'https://share.icloud.com/photos/sample',
    'https://www.icloud.com.cn/sharedalbum/#sample']) assert.ok(isPhotosLink(new URL(link)));
  for (const link of ['https://icloud.com.example.org/photos/sample', 'https://icloud.com/iclouddrive/sample',
    'http://icloud.com/photos/sample', 'https://icloud.com:8080/photos/sample']) assert.ok(!isPhotosLink(new URL(link)));
});

test('a browser download keeps its suggested name and bytes through the original selection dialog', {
  skip: !process.env.LOCALDROP_BROWSER_TEST, timeout: 20000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-photos-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await inbox(root);
  const browser = await browserEngine().launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ acceptDownloads: true });
  const url = new URL('https://www.icloud.com/photos/#example');
  const html = [
    '<button onclick="document.querySelector(\'dialog\').showModal()">Download</button>',
    '<dialog><button id="original">Unmodified Originals</button><button id="get">Download</button></dialog>',
    '<script>let value = 1;',
    'document.getElementById("original").onclick = () => value = 8;',
    'document.getElementById("get").onclick = () => {',
    'const a = document.createElement("a"); a.download = "movie.mov";',
    'a.href = URL.createObjectURL(new Blob([new Uint8Array(4194331).fill(value)])); a.click();',
    '};</script>',
  ].join('');
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
  const save = (path, name) => importFile(path, store, name);
  const results = await receivePhotos(page, url, save);
  assert.equal(results.length, 1);
  assert.match(results[0].path, /^视频\/\d{4}-\d{2}-\d{2}\/movie\.mov$/);
  assert.equal(digest(await readFile(join(root, results[0].path))), digest(Buffer.alloc(chunkSize + 27, 8)));
});
