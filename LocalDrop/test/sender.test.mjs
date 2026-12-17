import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserEngine } from '../icloud.mjs';
import { receive } from '../server.mjs';
import { chunkSize, digest } from '../storage.mjs';

const browserTest = { skip: !process.env.LOCALDROP_BROWSER_TEST, timeout: 20000 };
const movie = { name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('abcdefghij') };
const photo = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('xyz') };

async function sender(t, handleApi, { remote = true, waitFor = remote ? '#status.active' : '#pin', freeze = false } = {}) {
  const browser = await browserEngine().launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  if (freeze) {
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
  }
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: remote ? html.replace('<html ', '<html data-tailscale ') : html });
    if (path.startsWith('/api/')) return handleApi(route, path);
    if (!['/app.js', '/transfer.js', '/sha256.js', '/style.css'].includes(path)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../public' + path, import.meta.url)) });
  });
  await page.goto('http://localdrop.test/');
  await page.locator(waitFor).waitFor();
  return page;
}

async function linkedSender(t, { freeze = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'localdrop-sender-'));
  let receiver, browser;
  t.after(async () => {
    await browser?.close();
    await receiver?.close();
    await rm(root, { recursive: true, force: true });
  });
  receiver = await receive({ root, port: 0, lan: null, internet: true, openTunnel(target) {
    return { origin: new URL(target).origin, close() {}, closed: new Promise(() => {}) };
  } });
  browser = await browserEngine().launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(5000);
  if (freeze) {
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
  }
  await page.goto(receiver.remoteUrl);
  await page.locator('#status.active').waitFor();
  return { page, receiver, root };
}

test('an encrypted link survives a refresh and sends a video until disconnected', browserTest, async t => {
  const { page, receiver, root } = await linkedSender(t);
  assert.equal(new URL(page.url()).hash, '');
  await page.reload();
  await page.locator('#status.active').waitFor();
  await page.locator('#media').setInputFiles(movie);
  await page.locator('#queue [data-state=done]').waitFor();
  const { recent } = await (await fetch(receiver.dashboard + 'api/receiver')).json();
  assert.equal(recent.length, 1);
  assert.ok(recent[0].path.startsWith('视频/'));
  assert.deepEqual(await readFile(join(root, recent[0].path)), movie.buffer);
  await page.locator('#disconnect').click();
  await page.reload();
  await page.locator('#notice').waitFor();
  assert.equal(await page.locator('#album').isVisible(), false);
});

test('copying receipts for namesakes and repeat uploads uses the archived relative path', browserTest, async t => {
  const { page, root } = await linkedSender(t);
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => window.copied.push(value) } });
  });
  const second = { ...movie, buffer: Buffer.from('zyxwvutsrq') };
  await page.locator('#media').setInputFiles([movie, second, second]);
  const buttons = page.getByRole('button', { name: '复制给助手' });
  await buttons.nth(2).waitFor();
  for (const button of await buttons.all()) await button.click();
  const [firstPath, secondPath, duplicatePath] = await page.evaluate(() => window.copied);
  assert.match(firstPath, /^视频\/\d{4}-\d{2}-\d{2}\/clip\.mp4$/);
  assert.equal(secondPath, firstPath.replace('clip.mp4', 'clip (2).mp4'));
  assert.equal(duplicatePath, secondPath);
  assert.deepEqual(await readFile(join(root, firstPath)), movie.buffer);
  assert.deepEqual(await readFile(join(root, secondPath)), second.buffer);
});

test('reselecting an encrypted video after a mid-upload refresh sends only the final chunk', browserTest, async t => {
  const { page, root, receiver } = await linkedSender(t);
  const video = { ...movie, buffer: Buffer.alloc(chunkSize + 77, 0x41) };
  video.buffer.fill(0x42, chunkSize);
  const sizes = [];
  await page.route('**/api/upload/chunk', route => {
    sizes.push(route.request().postDataBuffer().length);
    if (sizes.length === 2) return route.abort('connectionreset');
    return route.continue();
  });
  await page.locator('#media').setInputFiles(video);
  await page.getByText(/连接中断/).waitFor();
  await page.reload();
  await page.locator('#status.active').waitFor();
  await page.locator('#media').setInputFiles(video);
  await page.locator('#queue [data-state=done]').waitFor();
  assert.equal(sizes.length, 3);
  assert.ok(sizes[0] > chunkSize && sizes[1] < 1024);
  assert.equal(sizes[2], sizes[1]);
  const { recent } = await (await fetch(receiver.dashboard + 'api/receiver')).json();
  assert.equal(recent.length, 1);
  assert.equal(digest(await readFile(join(root, recent[0].path))), digest(video.buffer));
});

test('an encrypted link expires offline and never resumes its queue after reconnecting', browserTest, async t => {
  const { page, receiver } = await linkedSender(t, { freeze: true });
  await page.context().setOffline(true);
  await page.locator('#media').setInputFiles([movie, photo]);
  await page.getByText(/连接中断/).waitFor();
  await page.clock.fastForward(receiver.expiresAt - await page.evaluate(() => Date.now()) + 1);
  await page.getByText(/上传链接已失效/).waitFor();
  assert.equal(await page.locator('#queue [data-state=stopped]').count(), 2);
  assert.equal(await page.locator('#queue button:visible').count(), 0);
  assert.equal(await page.evaluate(() => history.state), null);
  const attempts = [];
  page.on('request', req => { if (req.url().includes('/api/')) attempts.push(req.url()); });
  await page.context().setOffline(false);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.clock.fastForward(60000);
  await page.reload();
  await page.locator('#notice').waitFor();
  assert.deepEqual(attempts, []);
});

test('refreshing an expired encrypted link skips pairing', browserTest, async t => {
  const { page, receiver } = await linkedSender(t, { freeze: true });
  let attempts = 0;
  page.on('request', req => { if (req.url().endsWith('/api/pair')) attempts++; });
  await page.clock.setSystemTime(new Date(receiver.expiresAt + 1));
  await page.reload();
  await page.getByText(/上传链接已失效/).waitFor();
  assert.equal(await page.locator('#album').isVisible(), false);
  assert.equal(await page.evaluate(() => history.state), null);
  assert.equal(attempts, 0);
});

test('a revoked encrypted link stops uploads and is forgotten on refresh', browserTest, async t => {
  const { page, receiver } = await linkedSender(t);
  const response = await fetch(receiver.dashboard + 'api/revoke', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 200);
  await page.locator('#media').setInputFiles(movie);
  await page.getByText(/上传链接已失效/).waitFor();
  assert.equal(await page.locator('#album').isVisible(), false);
  let attempts = 0;
  page.on('request', req => { if (req.url().endsWith('/api/pair')) attempts++; });
  await page.reload();
  await page.locator('#notice').waitFor();
  assert.equal(attempts, 0);
});

for (const cancel of [false, true]) {
  test('selecting a video while connecting ' + (cancel ? 'can be cancelled' : 'waits for verification'), browserTest, async t => {
    let hold, pairs = 0;
    const firstPair = new Promise(resolve => { hold = resolve; });
    const uploads = [];
    const page = await sender(t, (route, path) => {
      if (path === '/api/pair') {
        if (++pairs === 1) return hold(route);
        return route.fulfill({ json: { token: 'new', chunkSize: movie.buffer.length } });
      }
      uploads.push([path.split('/').pop(), route.request().headers().authorization]);
      if (path.endsWith('/start')) return route.fulfill({ json: { offset: 0, hashes: [] } });
      if (path.endsWith('/chunk')) return route.fulfill({ json: { offset: movie.buffer.length } });
      return route.fulfill({ json: { path: movie.name } });
    }, { waitFor: '#album', freeze: true });
    const pending = await firstPair;
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#album').click();
    await (await chooser).setFiles(movie);
    await page.locator('#queue [data-state=waiting]').waitFor();
    assert.deepEqual(uploads, []);
    if (cancel) {
      const aborted = page.waitForEvent('requestfailed', req => req === pending.request());
      await page.locator('#disconnect').click();
      await aborted;
    }
    await pending.fulfill({ json: { token: 'first', chunkSize: movie.buffer.length } });
    if (cancel) {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.clock.fastForward(60000);
      assert.equal(pairs, 1);
      await page.locator('#pair button').click();
      await page.locator('#status.active').waitFor();
      await page.locator('#queue [data-state=paused]').waitFor();
      assert.deepEqual(uploads, []);
      await page.locator('#queue button').click();
    }
    await page.locator('#queue [data-state=done]').waitFor();
    assert.deepEqual(uploads, ['start', 'chunk', 'finish'].map(action => [action, cancel ? 'Bearer new' : 'Bearer first']));
  });
}

for (const trigger of ['timer', 'online', 'visibilitychange', 'manual']) {
  test('initial remote connection recovers via ' + trigger + ' and stays disconnected on request', browserTest, async t => {
    let pairs = 0;
    const page = await sender(t, route => {
      if (++pairs === 1) return route.abort('internetdisconnected');
      return route.fulfill({ json: { token: 'ready', chunkSize: 4 } });
    }, { waitFor: '#notice', freeze: true });
    assert.equal(pairs, 1);
    if (trigger === 'timer') await page.clock.fastForward(15000);
    else if (trigger === 'manual') await page.locator('#pair button').click();
    else await page.evaluate(event => {
      const target = event === 'online' ? window : document;
      target.dispatchEvent(new Event(event));
      target.dispatchEvent(new Event(event));
    }, trigger);
    await page.locator('#status.active').waitFor();
    assert.equal(await page.locator('#notice').isVisible(), false);
    await page.locator('#disconnect').click();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.fastForward(60000);
    assert.equal(await page.locator('#pair-panel').isVisible(), true);
    assert.equal(pairs, 2);
  });
}

test('remote account rejection stops retries after a failed connection', browserTest, async t => {
  let pairs = 0;
  const page = await sender(t, route => {
    if (++pairs === 1) return route.abort('connectionreset');
    return route.fulfill({ status: 403, json: { error: 'account denied' } });
  }, { waitFor: '#notice', freeze: true });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText('account denied').waitFor();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(60000);
  assert.equal(pairs, 2);
  assert.equal(await page.locator('#album').isVisible(), false);
});

test('remote sender resumes a video after session expiry and sends the next selection', browserTest, async t => {
  let pairs = 0, videoId;
  const starts = [], accepted = [], hashes = [];
  const page = await sender(t, (route, path) => {
    const req = route.request();
    const auth = req.headers().authorization;
    if (path === '/api/pair') return route.fulfill({ json: { token: String(++pairs), chunkSize: 4 } });
    if (path === '/api/upload/start') {
      const { id, name } = req.postDataJSON();
      videoId ??= id;
      starts.push([name, auth]);
      const saved = id === videoId ? hashes : [];
      return route.fulfill({ json: { offset: saved.length * 4, hashes: saved } });
    }
    if (path.endsWith('/chunk')) {
      const offset = Number(req.headers()['x-offset']);
      if (offset === 4 && auth === 'Bearer 1') return route.fulfill({ status: 401, json: { error: 'expired' } });
      const bytes = req.postDataBuffer();
      if (path.includes(videoId)) hashes.push(digest(bytes));
      accepted.push([offset, bytes.toString()]);
      return route.fulfill({ json: { offset: offset + bytes.length } });
    }
    return route.fulfill({ json: { path: path.includes(videoId) ? movie.name : photo.name } });
  });
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#album').click();
  await (await chooser).setFiles([movie, photo]);
  await page.locator('#queue [data-state=done]').nth(1).waitFor();
  assert.equal(pairs, 2);
  assert.deepEqual(starts, [[movie.name, 'Bearer 1'], [movie.name, 'Bearer 2'], [photo.name, 'Bearer 2']]);
  assert.deepEqual(accepted, [[0, 'abcd'], [4, 'efgh'], [8, 'ij'], [0, 'xyz']]);
});

test('LAN sender waits for a fresh PIN and retains the original queue', browserTest, async t => {
  const pairs = [], starts = [];
  const page = await sender(t, (route, path) => {
    const req = route.request();
    if (path === '/api/pair') {
      pairs.push(req.postDataJSON());
      return route.fulfill({ json: { token: String(pairs.length), chunkSize: 4 } });
    }
    const { name } = req.postDataJSON();
    starts.push([name, req.headers().authorization]);
    if (starts.length === 1) return route.fulfill({ status: 401, json: { error: 'expired' } });
    return route.fulfill({ json: { path: name, hashes: [] } });
  }, { remote: false });
  assert.equal(await page.locator('#album').isVisible(), false);
  const pair = async pin => {
    await page.locator('#pin').fill(pin);
    await page.locator('#pair button').click();
    await page.locator('#status.active').waitFor();
  };
  await pair('123456');
  await page.locator('#media').setInputFiles([movie, photo]);
  await page.locator('#pin').waitFor();
  assert.deepEqual(pairs, [{ pin: '123456' }]);
  assert.equal(await page.locator('#queue [data-state=waiting]').count(), 2);
  await pair('234567');
  await page.locator('#queue [data-state=done]').nth(1).waitFor();
  assert.deepEqual(pairs, [{ pin: '123456' }, { pin: '234567' }]);
  assert.deepEqual(starts, [[movie.name, 'Bearer 1'], [movie.name, 'Bearer 2'], [photo.name, 'Bearer 2']]);
});

test('repeated remote expiry stops automatic reconnection and keeps the queue for manual recovery', browserTest, async t => {
  let pairs = 0;
  const starts = [];
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: String(++pairs), chunkSize: 4 } });
    const req = route.request();
    const { name } = req.postDataJSON();
    starts.push([name, req.headers().authorization]);
    if (pairs <= 2) return route.fulfill({ status: 401, json: { error: 'expired' } });
    return route.fulfill({ json: { path: name, hashes: [] } });
  });
  await page.locator('#media').setInputFiles([movie, photo]);
  await page.locator('#pair-panel').waitFor();
  assert.equal(pairs, 2);
  assert.equal(await page.locator('#pin').isVisible(), false);
  assert.equal(await page.locator('#queue [data-state=waiting]').count(), 2);
  await page.locator('#pair button').click();
  await page.locator('#queue [data-state=done]').nth(1).waitFor();
  assert.equal(pairs, 3);
  assert.deepEqual(starts, [[movie.name, 'Bearer 1'], [movie.name, 'Bearer 2'],
    [movie.name, 'Bearer 3'], [photo.name, 'Bearer 3']]);
});

async function pendingChunk(t, saved = 0) {
  const offsets = [];
  let ready;
  const first = new Promise(resolve => { ready = resolve; });
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'first', chunkSize: saved || movie.buffer.length } });
    if (path === '/api/upload/start') return route.fulfill({ json: {
      offset: saved, hashes: saved ? [digest(movie.buffer.subarray(0, saved))] : [],
    } });
    if (path.endsWith('/chunk')) {
      offsets.push(Number(route.request().headers()['x-offset']));
      if (offsets.length === 1) return ready(route);
      return route.fulfill({ json: { offset: movie.buffer.length } });
    }
    return route.fulfill({ json: { path: movie.name } });
  }, { freeze: true });
  await page.evaluate(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (bytes) {
      // Keep the actual request pending while the test controls the upload progress events.
      const progress = this.upload.onprogress;
      this.upload.onprogress = null;
      window.reportProgress = loaded => progress.call(this.upload, new ProgressEvent('progress', { loaded }));
      send.call(this, bytes);
    };
  });
  await page.locator('#media').setInputFiles(movie);
  return { page, offsets, pending: await first };
}

test('the screen stays awake only during active uploads and a denied request does not block sending', browserTest, async t => {
  let hold;
  const pending = new Promise(resolve => { hold = resolve; });
  let attempts = 0;
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'ready', chunkSize: 4 } });
    if (++attempts === 1) return hold(route);
    return route.fulfill({ json: { path: movie.name, hashes: [] } });
  });
  await page.evaluate(() => {
    window.locks = [];
    Object.defineProperty(navigator, 'wakeLock', { value: { async request(type) {
      window.locks.push(type);
      if (window.locks.length === 5) throw new DOMException('Denied', 'NotAllowedError');
      return { async release() { window.locks.push('released'); } };
    } } });
  });
  const locks = () => page.evaluate(() => window.locks);
  await page.locator('#media').setInputFiles(movie);
  await pending;
  assert.deepEqual(await locks(), ['screen']);
  await page.locator('#queue button').click();
  await page.locator('#queue [data-state=paused]').waitFor();
  assert.deepEqual(await locks(), ['screen', 'released']);
  await page.locator('#queue button').click();
  await page.locator('#queue [data-state=done]').waitFor();
  assert.deepEqual(await locks(), ['screen', 'released', 'screen', 'released']);
  await page.locator('#media').setInputFiles(movie);
  await page.locator('#queue [data-state=done]').nth(1).waitFor();
  assert.deepEqual(await locks(), ['screen', 'released', 'screen', 'released', 'screen']);
});

test('a chunk making progress for six minutes waits for acknowledgement without restarting', browserTest, async t => {
  const { page, offsets, pending } = await pendingChunk(t);
  for (let sent = 1; sent <= 6; sent++) {
    await page.clock.fastForward(60000);
    await page.evaluate(n => window.reportProgress(n), sent);
    assert.equal(await page.locator('#queue progress').evaluate(bar => bar.value), sent * 10);
  }
  await page.evaluate(n => window.reportProgress(n), movie.buffer.length);
  await page.getByText(/等待接收端确认/).waitFor();
  assert.equal(await page.locator('#queue progress').evaluate(bar => bar.value), 99);
  assert.equal(await page.locator('#queue [data-state=done]').count(), 0);
  await pending.fulfill({ json: { offset: movie.buffer.length } });
  await page.locator('#queue [data-state=done]').waitFor();
  assert.deepEqual(offsets, [0]);
});

test('a stalled chunk retries from the confirmed offset even with repeated progress events', browserTest, async t => {
  const { page, offsets } = await pendingChunk(t);
  await page.evaluate(() => window.reportProgress(5));
  await page.clock.fastForward(60000);
  await page.evaluate(() => window.reportProgress(5));
  await page.clock.fastForward(30000);
  await page.getByText(/连接中断/).waitFor();
  assert.equal(await page.locator('#queue progress').evaluate(bar => bar.value), 0);
  await page.clock.fastForward(1000);
  await page.locator('#queue [data-state=done]').waitFor();
  assert.deepEqual(offsets, [0, 0]);
});

test('pausing an in-flight chunk aborts it and suppresses automatic retries', browserTest, async t => {
  const { page, offsets, pending } = await pendingChunk(t, 5);
  await page.evaluate(() => window.reportProgress(3));
  assert.equal(await page.locator('#queue progress').evaluate(bar => bar.value), 80);
  const aborted = page.waitForEvent('requestfailed', req => req === pending.request());
  await page.locator('#queue button').click();
  await aborted;
  await page.clock.fastForward(120000);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#queue [data-state=paused]').waitFor();
  assert.equal(await page.locator('#queue progress').evaluate(bar => bar.value), 50);
  await page.getByText(/接收端已确认 5 B/).waitFor();
  assert.deepEqual(offsets, [5]);
  await page.locator('#queue button').click();
  await page.locator('#queue [data-state=done]').waitFor();
  assert.deepEqual(offsets, [5, 5]);
});

test('a minute of receiver verification preserves the saved prefix', browserTest, async t => {
  const accepted = [];
  let starts = 0, ready;
  const verification = new Promise(resolve => { ready = resolve; });
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'first', chunkSize: 4 } });
    if (path === '/api/upload/start') {
      starts++;
      ready(route);
      return;
    }
    if (path.endsWith('/chunk')) {
      const req = route.request();
      const offset = Number(req.headers()['x-offset']);
      const bytes = req.postDataBuffer();
      accepted.push([offset, bytes.toString()]);
      return route.fulfill({ json: { offset: offset + bytes.length } });
    }
    return route.fulfill({ json: { path: movie.name } });
  });
  await page.clock.install();
  await page.locator('#media').setInputFiles(movie);
  const pending = await verification;
  await page.clock.fastForward(60000);
  await pending.fulfill({ json: { offset: 4, hashes: [digest(movie.buffer.subarray(0, 4))] } });
  await page.locator('#queue [data-state=done]').waitFor();
  assert.equal(starts, 1);
  assert.deepEqual(accepted, [[4, 'efgh'], [8, 'ij']]);
});

test('a long outage resumes on the online event without repeating a saved chunk', browserTest, async t => {
  const accepted = [], hashes = [];
  let outages = 0;
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'first', chunkSize: 4 } });
    if (path === '/api/upload/start') {
      if (hashes.length && outages < 10) {
        outages++;
        return route.abort('internetdisconnected');
      }
      return route.fulfill({ json: { offset: hashes.length * 4, hashes } });
    }
    if (path.endsWith('/chunk')) {
      const req = route.request();
      const offset = Number(req.headers()['x-offset']);
      const bytes = req.postDataBuffer();
      accepted.push([offset, bytes.toString()]);
      hashes.push(digest(bytes));
      if (offset === 0) return route.abort('connectionreset');
      return route.fulfill({ json: { offset: offset + bytes.length } });
    }
    return route.fulfill({ json: { path: movie.name } });
  });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.locator('#media').setInputFiles(movie);
  await page.getByText(/连接中断/).waitFor();
  for (let i = 0; i < 10; i++) {
    const failed = page.waitForEvent('requestfailed', req => req.url().endsWith('/api/upload/start'));
    await page.clock.fastForward(15000);
    await failed;
  }
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#queue [data-state=done]').waitFor();
  assert.equal(outages, 10);
  assert.deepEqual(accepted, [[0, 'abcd'], [4, 'efgh'], [8, 'ij']]);
});

test('returning to the foreground resumes an offline upload immediately', browserTest, async t => {
  let starts = 0;
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'first', chunkSize: 4 } });
    if (++starts === 1) return route.abort('internetdisconnected');
    return route.fulfill({ json: { path: movie.name, hashes: [] } });
  }, { freeze: true });
  await page.locator('#media').setInputFiles(movie);
  await page.getByText(/连接中断/).waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('#queue [data-state=done]').waitFor();
  assert.equal(starts, 2);
});

test('manual pause prevents a network recovery from restarting the file', browserTest, async t => {
  let starts = 0;
  const page = await sender(t, (route, path) => {
    if (path === '/api/pair') return route.fulfill({ json: { token: 'first', chunkSize: 4 } });
    starts++;
    return route.abort('internetdisconnected');
  });
  await page.clock.install();
  await page.locator('#media').setInputFiles(movie);
  await page.getByText(/连接中断/).waitFor();
  await page.locator('#queue button').click();
  await page.locator('#queue [data-state=paused]').waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.clock.fastForward(60000);
  assert.equal(starts, 1);
  assert.equal(await page.locator('#queue [data-state=paused]').count(), 1);
});

for (const action of ['pause', 'disconnect']) {
  test(action + ' cancels an in-flight remote reconnection', browserTest, async t => {
    let pairs = 0, uploads = 0, pending;
    const page = await sender(t, (route, path) => {
      if (path === '/api/pair') {
        if (++pairs === 1) return route.fulfill({ json: { token: 'first', chunkSize: 4 } });
        pending = route;
        return;
      }
      uploads++;
      return route.fulfill({ status: 401, json: { error: 'expired' } });
    });
    const reconnecting = page.waitForRequest('**/api/pair');
    await page.locator('#media').setInputFiles(action === 'pause' ? [movie] : [movie, photo]);
    const pairing = await reconnecting;
    const aborted = page.waitForEvent('requestfailed', req => req === pairing);
    await page.locator(action === 'pause' ? '#queue button' : '#disconnect').click();
    await aborted;
    await pending.fulfill({ json: { token: 'late', chunkSize: 4 } });
    await page.locator('#queue [data-state=paused]').nth(action === 'pause' ? 0 : 1).waitFor();
    assert.equal(await page.locator('#pair-panel').isVisible(), action === 'disconnect');
    assert.equal(pairs, 2);
    assert.equal(uploads, 1);
  });
}
