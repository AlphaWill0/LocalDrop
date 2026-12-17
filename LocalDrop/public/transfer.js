import { sha256 } from './sha256.js';

const encode = text => new TextEncoder().encode(text);
const hashText = text => sha256(encode(text));

function putChunk(path, headers, bytes, signal, progress) {
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();
  let timer, sent = 0;
  function watch() {
    clearTimeout(timer);
    timer = setTimeout(abort, 90000);
  }
  return new Promise((resolve, reject) => {
    xhr.open('PUT', path);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = ({ loaded }) => {
      if (loaded <= sent) return;
      sent = loaded;
      watch();
      progress?.(loaded);
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    xhr.onerror = xhr.onabort = xhr.ontimeout = reject;
    signal?.addEventListener('abort', abort, { once: true });
    watch();
    xhr.send(bytes);
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  });
}

export async function request(path, { token, data, bytes, headers, signal, progress, packet } = {}) {
  signal?.throwIfAborted();
  const requestHeaders = { ...(token && { Authorization: 'Bearer ' + token }),
    ...(data && { 'Content-Type': 'application/json' }), ...headers };
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timeout;
  try {
    let status, text;
    if (bytes && typeof XMLHttpRequest !== 'undefined') {
      ({ status, text } = await putChunk(path, requestHeaders, bytes, signal, progress));
    } else {
      signal?.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(abort, bytes || path === '/api/upload/start' ? 300000 : 15000);
      const response = await fetch(path, {
        method: bytes ? 'PUT' : data || packet ? 'POST' : 'GET', headers: requestHeaders,
        body: bytes ?? packet ?? JSON.stringify(data), signal: controller.signal, redirect: 'error',
      });
      status = response.status;
      text = await response.text();
    }
    let result;
    try { result = JSON.parse(text); }
    catch (error) {
      throw Object.assign(new Error('接收端响应格式异常，请确认发送地址', { cause: error }), { status });
    }
    if (status < 200 || status >= 300) throw Object.assign(new Error(result.error), { status });
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error.status) throw error;
    throw Object.assign(new Error('无法连接接收端，请检查 Wi-Fi 和接收端是否开启', { cause: error }), { status: 0 });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function encryptedRequest(cipher, path, data, { bytes, progress, signal, origin = '' } = {}) {
  signal?.throwIfAborted();
  const meta = encode(JSON.stringify(data) + '\n');
  const plain = new Uint8Array(meta.length + (bytes?.length ?? 0));
  plain.set(meta);
  if (bytes) plain.set(bytes, meta.length);
  const packet = await cipher.seal(plain, path);
  const reply = await request(origin + path, {
    token: cipher.token, signal, headers: { 'Content-Type': 'application/octet-stream' },
    ...(bytes ? { bytes: packet, progress: sent => progress?.(Math.max(0, sent - (packet.length - bytes.length))) } : { packet }),
  });
  const context = path + ':' + btoa(String.fromCharCode(...packet.subarray(0, 12)));
  try {
    const sealed = Uint8Array.from(atob(reply.sealed), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(await cipher.unseal(sealed, context)));
  } catch (cause) {
    throw new Error('无法核实接收端回执，请重新打开完整的上传链接。', { cause });
  }
}

function delay(ms, signal, wakeOnNetwork) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, ms);
    function onVisible() {
      if (!document.hidden) finish();
    }
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      if (wakeOnNetwork) {
        globalThis.removeEventListener?.('online', finish);
        globalThis.document?.removeEventListener('visibilitychange', onVisible);
      }
      if (signal.aborted) reject(signal.reason);
      else resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
    if (wakeOnNetwork) {
      globalThis.addEventListener?.('online', finish, { once: true });
      globalThis.document?.addEventListener('visibilitychange', onVisible);
    }
  });
}

export async function upload(file, session, signal, update, remote = false) {
  const { chunkSize, cipher } = session;
  const { name, size } = file;
  const read = async (start, length) => {
    signal.throwIfAborted();
    const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
    signal.throwIfAborted();
    if (bytes.length !== Math.min(length, size - start)) throw new Error('无法完整读取文件，请重新选择');
    return bytes;
  };
  update('正在识别文件', 0);
  const sample = 64 * 1024;
  const head = await sha256(await read(0, sample));
  const tail = size > sample ? await sha256(await read(size - sample, sample)) : head;
  let id = await hashText(JSON.stringify([name, size, head, tail]));
  const checked = [];
  let retries = 0;
  let reconnect = false;
  let renewed = false;
  let offset = 0;
  while (true) {
    signal.throwIfAborted();
    try {
      if (reconnect) {
        update('正在重新连接接收端', offset);
        const next = await request('/api/pair', { data: {}, signal });
        signal.throwIfAborted();
        if (next.chunkSize !== chunkSize) throw new Error('接收端分块大小已变化，请刷新页面后重新选择文件');
        session.token = next.token;
        reconnect = false;
        renewed = true;
      }
      const { token } = session;
      update('正在等待接收端核对进度', offset);
      const info = { id, name, size };
      const state = cipher ? await encryptedRequest(cipher, '/api/upload/start', info, { signal })
        : await request('/api/upload/start', { token, signal, data: info });
      // Sampling only finds a candidate. Verify every skipped chunk, including completed files.
      let mismatch = false;
      for (let i = 0; i < state.hashes.length; i++) {
        if (!checked[i]) {
          update('正在核对已传内容', i * chunkSize);
          checked[i] = await sha256(await read(i * chunkSize, chunkSize));
        }
        if (checked[i] !== state.hashes[i]) {
          id = await hashText(id + ':' + i + ':' + checked[i]);
          mismatch = true;
          break;
        }
      }
      if (mismatch) continue;
      if (state.path) return { path: state.path, existed: true };
      offset = state.offset;
      while (offset < size) {
        update('正在发送', offset);
        const bytes = await read(offset, chunkSize);
        const index = offset / chunkSize;
        const hash = checked[index] ??= await sha256(bytes);
        const progress = sent => update(sent === bytes.length ? '等待接收端确认' : '正在发送', offset + sent, offset);
        const next = cipher
          ? await encryptedRequest(cipher, '/api/upload/chunk', { id, offset, hash }, { signal, bytes, progress })
          : await request('/api/upload/' + id + '/chunk', {
            token, signal, bytes, progress, headers: { 'X-Offset': String(offset), 'X-SHA256': hash },
          });
        if (next.offset !== offset + bytes.length) throw new Error('接收端进度异常，请重新选择文件');
        offset = next.offset;
        retries = 0;
        renewed = false;
      }
      update('正在归档', size);
      if (cipher) return await encryptedRequest(cipher, '/api/upload/finish', { id }, { signal });
      return await request('/api/upload/' + id + '/finish', { token, signal, data: {} });
    } catch (error) {
      signal.throwIfAborted();
      if (remote && !cipher && error.status === 401 && !renewed && !reconnect) {
        reconnect = true;
        continue;
      }
      const offline = error.status === 0;
      if (!offline && (![408, 409, 422, 423, 502, 503, 504].includes(error.status) || retries >= 8)) throw error;
      const seconds = Math.min(2 ** Math.min(retries++, 4), 15);
      update((offline ? '连接中断，恢复后自动续传' : error.message) + '，' + seconds + ' 秒后重试', offset);
      await delay(seconds * 1000, signal, offline);
    }
  }
}
