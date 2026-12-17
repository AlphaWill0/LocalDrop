import assert from 'node:assert/strict';
import test from 'node:test';
import { browserEngine } from '../icloud.mjs';
import { chunkSize, digest } from '../storage.mjs';

const preview = process.env.LOCALDROP_INBOX_PREVIEW;
const browserTest = { skip: !preview, timeout: 20000 };
const movie = { name: 'trip.MOV', mimeType: 'video/quicktime', buffer: Buffer.from('clip') };

async function inboxPage(t, records, handleUpload) {
  const url = new URL(preview);
  assert.equal(url.hostname, '127.0.0.1');
  const browser = await browserEngine().launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  await page.route('**/api/transfers**', route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: [...records.values()] });
    return handleUpload(route, new URL(request.url()).searchParams);
  });
  await page.goto(url.href);
  await page.getByText('正在读取传输记录…').waitFor({ state: 'hidden' });
  return page;
}

test('the inbox only allows closing once both videos finish and releases the screen on pause', browserTest, async t => {
  const records = new Map();
  let holdSecond = true;
  const page = await inboxPage(t, records, (route, query) => {
    const id = query.get('id');
    if (route.request().method() === 'POST') {
      if (!records.has(id)) records.set(id, { id, ...route.request().postDataJSON(), updated: Date.now(), offset: 0, status: 'uploading' });
    } else {
      const row = records.get(id);
      if (row.name === 'second.MOV' && holdSecond) return;
      row.status = 'ready';
      row.offset = row.size;
    }
    return route.fulfill({ json: records.get(id) });
  });
  await page.getByText('还没有传输记录').waitFor();
  await page.evaluate(() => {
    window.locks = 0;
    Object.defineProperty(navigator, 'wakeLock', { value: { async request() {
      window.locks++;
      return { async release() { window.locks--; } };
    } } });
  });
  const secondPut = page.waitForRequest(request => request.method() === 'PUT' && records.size === 2);
  await page.getByLabel('相册', { exact: true }).setInputFiles([movie, { ...movie, name: 'second.MOV' }]);
  await secondPut;
  const close = page.getByText(/可以关闭/);
  const second = page.locator('.row').filter({ hasText: 'second.MOV' });
  assert.equal(await close.count(), 0);
  await page.waitForFunction(() => window.locks === 1);
  await second.getByRole('button', { name: '暂停' }).click();
  await second.getByText(/已暂停/).waitFor();
  assert.equal(await close.count(), 0);
  await page.waitForFunction(() => window.locks === 0);
  holdSecond = false;
  await second.getByRole('button', { name: '继续' }).click();
  await close.waitFor();
  await page.waitForFunction(() => window.locks === 0);
  assert.deepEqual([...records.values()].map(row => row.status), ['ready', 'ready']);
  await page.reload();
  await page.getByText(/等待 Mac 取件/).first().waitFor();
  assert.equal(await close.count(), 0);
});

test('history asks for one original, rejects a namesake and only uploads missing bytes', browserTest, async t => {
  const buffer = Buffer.alloc(chunkSize + 9, 1);
  const hashes = [digest(buffer.subarray(0, chunkSize)), digest(buffer.subarray(chunkSize))];
  const id = digest(JSON.stringify([movie.name, buffer.length, hashes]));
  const row = { id, name: movie.name, size: buffer.length, offset: chunkSize, status: 'uploading', updated: Date.now() };
  const requests = [];
  const page = await inboxPage(t, new Map([[id, row]]), (route, query) => {
    const request = route.request();
    requests.push([request.method(), query.get('id'), query.get('offset')]);
    if (request.method() === 'PUT') {
      assert.deepEqual(request.postDataBuffer(), buffer.subarray(chunkSize));
      row.status = 'ready';
      row.offset = row.size;
    }
    return route.fulfill({ json: row });
  });
  async function choose(bytes) {
    const picking = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '选原文件' }).click();
    const picker = await picking;
    assert.equal(picker.isMultiple(), false);
    assert.match(await picker.element().getAttribute('accept'), /video/);
    await picker.setFiles({ ...movie, buffer: bytes });
  }
  const wrong = Buffer.from(buffer);
  wrong[0]++;
  await choose(wrong);
  await page.getByText(/不一致|不匹配/).waitFor();
  assert.deepEqual(requests, []);
  assert.equal(await page.getByRole('button', { name: '重试' }).count(), 0);
  assert.equal(await page.getByText(/可以关闭/).count(), 0);
  await choose(buffer);
  await page.getByText(/可以关闭/).waitFor();
  assert.deepEqual(requests, [['POST', id, null], ['PUT', id, String(chunkSize)]]);
});

test('a saved receipt copies the exact Mac path, including the namesake suffix', browserTest, async t => {
  const path = '视频/2026-12-17/trip (2).MOV';
  const row = { id: digest('saved'), name: movie.name, path, size: 4, offset: 4, status: 'saved', updated: Date.now() };
  const page = await inboxPage(t, new Map([[row.id, row]]), () => assert.fail('unexpected upload'));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) { window.copied = text; } } });
  });
  await page.getByRole('button', { name: '复制给助手' }).click();
  assert.equal(await page.evaluate(() => window.copied), path);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
