import { request, encryptedRequest, upload } from './transfer.js';

const byId = id => document.getElementById(id);
function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return Number(bytes.toFixed(1)) + ' ' + units[unit];
}

function status(label, active = false) {
  byId('status').textContent = label;
  byId('status').classList.toggle('active', active);
}

function notice(text = '') {
  byId('notice').hidden = !text;
  byId('notice').textContent = text;
}

let toastTimer;
function toast(text) {
  clearTimeout(toastTimer);
  byId('toast').textContent = text;
  byId('toast').hidden = false;
  toastTimer = setTimeout(() => { byId('toast').hidden = true; }, 2600);
}

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast('已复制到剪贴板');
  } catch {
    window.prompt('浏览器未允许复制，请手动复制', value);
  }
}

function showRecent({ root, recent }) {
  const list = byId('recent');
  if (!recent.length) {
    const empty = element('div', 'empty');
    empty.append(icon('box'), element('span', '', '还没有收到文件'));
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...recent.map(({ path, size, time }) => {
    const row = element('div', 'row');
    const info = element('div', 'info');
    const parts = path.split('/');
    const title = element('strong', '', parts.pop());
    const clock = new Date(time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    info.append(title, element('p', '', [parts.join(' / '), formatSize(size), clock].join('  ·  ')));
    const button = element('button', 'text', '复制路径');
    button.onclick = () => copy(root + (root.endsWith('/') ? '' : '/') + path);
    row.append(icon('file'), info, button);
    return row;
  }));
}

async function receiver() {
  let last;
  byId('open').onclick = async () => {
    try { await request('/api/open', { data: {} }); }
    catch (error) { toast(error.message); }
  };
  async function refresh() {
    try {
      const data = await request('/api/receiver');
      byId('receiver').hidden = false;
      byId('connect').hidden = !data.url;
      const ready = !!(data.url || data.remoteUrl);
      status(ready ? '正在接收' : data.expiresAt ? '远程接收已停止' : '未连接局域网', ready);
      notice(ready ? '' : data.expiresAt ? '上传链接已失效。如需继续，请重新启动远程接收。' : '未检测到可用的局域网地址。请连接 Wi-Fi 后重新启动 LocalDrop。');
      if (!last || data.pin !== last.pin || data.url !== last.url || data.remoteUrl !== last.remoteUrl) {
        byId('remote').hidden = !data.remoteUrl;
        byId('receiver-hint').textContent = data.expiresAt
          ? '手机或笔记本打开完整链接即可上传。请勿公开分享。'
          : data.remoteUrl ? '在另一台已连接的设备上打开发送地址即可。' : '让发送设备和这台电脑连接同一局域网。';
        byId('revoke').hidden = !data.expiresAt;
        byId('remote-label').textContent = data.expiresAt ? '上传链接 · 有效期至 ' + new Date(data.expiresAt).toLocaleString('zh-CN') : '远程发送';
        if (data.remoteUrl) {
          byId('remote-url').href = data.remoteUrl;
          byId('remote-url').textContent = new URL(data.remoteUrl).origin;
          byId('copy-remote').onclick = () => copy(data.remoteUrl);
          byId('revoke').onclick = async () => {
            try {
              await request('/api/revoke', { data: {} });
              byId('remote').hidden = true;
              status('远程接收已停止');
              toast('链接已失效');
            } catch (error) { notice(error.message); }
          };
        } else {
          byId('remote-url').removeAttribute('href');
          byId('copy-remote').onclick = null;
        }
        if (data.url) {
          byId('qr').src = '/qr.svg';
          byId('url').href = byId('url').textContent = data.url;
          byId('copy-url').onclick = () => copy(data.url);
          byId('digits').replaceChildren(...Array.from(data.pin, digit => element('span', '', digit)));
        }
        byId('root').textContent = data.root;
        byId('copy-root').onclick = () => copy(data.root);
        byId('open').hidden = !data.canOpen;
      }
      if (!last || JSON.stringify(last.recent) !== JSON.stringify(data.recent)) showRecent(data);
      last = data;
    } catch (error) {
      status('接收已停止');
      byId('connect').hidden = true;
      byId('remote').hidden = true;
      notice(error.message + '。重新启动 LocalDrop 后，此页面会自动刷新。');
      last = undefined;
    }
    setTimeout(refresh, 2500);
  }
  await refresh();
}

function sender() {
  const internet = document.documentElement.hasAttribute('data-internet');
  const remote = internet || document.documentElement.hasAttribute('data-tailscale');
  let secret = internet ? location.hash.slice(1) || history.state?.invitation : '';
  let expiresAt = internet && !location.hash ? history.state?.expiresAt : undefined;
  let expiryTimer;
  if (internet) {
    byId('shortcut').hidden = true;
    if (location.hash) history.replaceState(null, '', location.pathname);
  }
  const jobs = new Set();
  let session;
  let pairing;
  let running = false;
  let wakeLock;
  let requestingLock = false;
  let retryTimer;
  let retrySeconds = 1;
  byId('sender').hidden = false;
  byId('destination').textContent = (internet ? '加密上传' : '接收端') + '  ·  ' + location.host;
  if (remote) {
    byId('pin').hidden = true;
    byId('pin').disabled = true;
    byId('pair-hint').textContent = internet ? '使用完整的限时链接自动连接，无需配对码。' : '使用与接收电脑相同的账号连接。';
    byId('pair').querySelector('button').textContent = '重新连接';
    window.addEventListener('online', retryPair);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) retryPair();
    });
  }

  function retryPair() {
    if (checkExpiry()) return;
    if (retryTimer !== undefined) pair({});
  }

  function cancelRetry() {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  function checkExpiry() {
    if (!expiresAt || Date.now() < expiresAt) return false;
    disconnect('上传链接已失效，请用新链接重新选择原文件续传。');
    return true;
  }

  function watchExpiry() {
    clearTimeout(expiryTimer);
    if (checkExpiry()) return false;
    if (expiresAt) expiryTimer = setTimeout(checkExpiry, expiresAt - Date.now());
    return true;
  }

  function connected(value, connecting = false) {
    session = value;
    const selecting = !!session || (remote && connecting);
    byId('upload').hidden = !selecting;
    byId('pair-panel').hidden = selecting && retryTimer === undefined;
    byId('disconnect').textContent = session ? '断开连接' : '取消连接';
    byId('drop').querySelector('p').textContent = session ? '支持多选，选好后自动发送' : '可以先选文件，连接成功后自动发送';
    byId('pin').value = '';
    if (remote) status(session ? '已连接' : '未连接', !!session);
    else status(session ? '已配对' : '等待配对', !!session);
  }

  async function pair(data) {
    const button = byId('pair').querySelector('button');
    if (button.disabled || (internet && !secret) || checkExpiry()) return;
    cancelRetry();
    pairing = new AbortController();
    const { signal } = pairing;
    button.disabled = true;
    if (remote) connected(null, true);
    status(remote ? '正在连接' : '正在配对');
    notice();
    try {
      if (internet) {
        const { invitation } = await import('./seal.js');
        const cipher = await invitation(secret);
        const details = await encryptedRequest(cipher, '/api/pair', {}, { signal });
        signal.throwIfAborted();
        expiresAt = details.expiresAt;
        if (!watchExpiry()) return;
        history.replaceState({ invitation: secret, expiresAt }, '', location.pathname);
        byId('destination').textContent = '加密上传 · 有效期至 ' + new Date(details.expiresAt).toLocaleString('zh-CN');
        connected({ ...details, cipher });
      } else {
        const details = await request('/api/pair', { data, signal });
        signal.throwIfAborted();
        connected(details);
      }
      retrySeconds = 1;
      pump();
    } catch (error) {
      if (signal.aborted) return;
      if (remote && [0, 502, 503, 504].includes(error.status)) {
        notice('暂时无法连接接收端，' + retrySeconds + ' 秒后自动重试。');
        retryTimer = setTimeout(retryPair, retrySeconds * 1000);
        connected(null, true);
        retrySeconds = Math.min(retrySeconds * 2, 15);
      } else {
        if (internet) return disconnect(error.message);
        connected(null);
        retrySeconds = 1;
        notice(error.message);
      }
    } finally {
      if (pairing?.signal === signal) {
        pairing = undefined;
        button.disabled = false;
      }
    }
  }

  async function keepAwake() {
    if (!navigator.wakeLock || !running || document.hidden || requestingLock || (wakeLock && !wakeLock.released)) return;
    requestingLock = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (running && !document.hidden) wakeLock = lock;
      else await lock.release();
    } catch (error) {
      console.warn('无法保持屏幕常亮，传输时请避免锁屏。', error);
    } finally { requestingLock = false; }
  }
  document.addEventListener('visibilitychange', keepAwake);

  async function pump() {
    if (running || !session) return;
    running = true;
    try {
      while (session) {
        const job = [...jobs].find(item => item.state === 'waiting');
        if (!job) break;
        const controller = new AbortController();
        job.controller = controller;
        job.set('sending', '准备发送');
        keepAwake();
        try {
          const saved = await upload(job.file, session, controller.signal, (message, bytes, confirmed = bytes) => {
            job.confirmed = confirmed;
            const percent = job.file.size ? Math.min(99, Math.floor(100 * bytes / job.file.size)) : 0;
            job.bar.value = percent;
            job.detail.textContent = message + ' · ' + percent + '% · ' + formatSize(bytes) + ' / ' + formatSize(job.file.size);
          }, remote);
          job.path = saved.path;
          job.bar.value = 100;
          job.set('done', (saved.existed ? '已在收件箱' : '已送达') + ' · ' + saved.path);
          job.file = null;
        } catch (error) {
          job.bar.value = job.file.size ? Math.min(99, Math.floor(100 * job.confirmed / job.file.size)) : 0;
          if (internet && !secret) {
            job.set('stopped', '请重新打开有效链接，选择原文件续传');
          } else if (controller.signal.aborted) {
            job.set('paused', job.confirmed ? '已暂停 · 接收端已确认 ' + formatSize(job.confirmed) : '已暂停 · 点「继续」恢复发送');
          } else if (error.status === 401 || (remote && [403, 410].includes(error.status))) {
            if (internet) return disconnect(error.message);
            connected(null);
            job.set('waiting', remote ? '重新连接后自动继续' : '重新配对后自动继续');
            notice(remote && !internet && error.status === 401 ? '连接已过期，点「重新连接」继续发送。' : error.message);
          } else job.set('error', error.message);
        }
      }
    } finally {
      running = false;
      wakeLock?.release().catch(error => console.warn('无法释放屏幕常亮请求。', error));
      wakeLock = undefined;
    }
  }

  function enqueue(files) {
    if (byId('upload').hidden) return toast(remote ? '请先连接接收端' : '请先配对');
    for (const file of files) {
      const row = element('div', 'row');
      const info = element('div', 'info');
      const detail = element('p', '');
      const bar = element('progress', '');
      bar.max = 100;
      bar.value = 0;
      bar.setAttribute('aria-label', file.name + ' 发送进度');
      const button = element('button', 'text');
      const job = { file, row, detail, bar, set(state, label) {
        job.state = state;
        row.dataset.state = state;
        detail.textContent = label;
        button.hidden = state === 'stopped';
        button.textContent = state === 'done' ? '复制给助手' : state === 'error' ? '重试' : state === 'paused' ? '继续' : '暂停';
      } };
      button.onclick = () => {
        if (job.state === 'done') return copy(job.path);
        if (job.state === 'sending') job.controller.abort();
        else if (job.state === 'waiting') job.set('paused', '已暂停');
        else { job.set('waiting', '等待发送'); pump(); }
      };
      info.append(element('strong', '', file.name), detail, bar);
      row.append(icon('file'), info, button);
      job.set('waiting', (session ? '等待发送' : '等待连接，尚未发送') + ' · ' + formatSize(file.size));
      jobs.add(job);
      byId('queue').append(row);
    }
    byId('jobs').hidden = !jobs.size;
    pump();
  }

  byId('clear').onclick = () => {
    for (const job of jobs) {
      if (job.state === 'done') { job.row.remove(); jobs.delete(job); }
    }
    byId('jobs').hidden = !jobs.size;
  };
  for (const [button, input] of [['album', 'media'], ['browse', 'files']]) {
    const picker = byId(input);
    byId(button).onclick = () => picker.click();
    picker.onchange = () => { enqueue(picker.files); picker.value = ''; };
  }
  const drop = byId('drop');
  document.ondragover = event => {
    event.preventDefault();
    if (!byId('upload').hidden) drop.classList.add('over');
  };
  document.ondragleave = event => { if (!event.relatedTarget) drop.classList.remove('over'); };
  document.ondrop = event => {
    event.preventDefault();
    drop.classList.remove('over');
    if ([...event.dataTransfer.items].some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      return toast('请先将文件夹压缩为 ZIP 再发送');
    }
    enqueue(event.dataTransfer.files);
  };
  function disconnect(message) {
    cancelRetry();
    pairing?.abort();
    pairing = undefined;
    byId('pair').querySelector('button').disabled = false;
    retrySeconds = 1;
    notice(message);
    if (internet) {
      clearTimeout(expiryTimer);
      expiresAt = undefined;
      secret = '';
      history.replaceState(null, '', location.pathname);
      byId('pair').hidden = true;
      byId('pair-hint').textContent = '请重新打开完整的有效上传链接，选择原文件续传。';
    }
    for (const job of jobs) {
      if (job.state === 'sending') job.controller.abort();
      if (internet && job.state !== 'done') job.set('stopped', '请重新打开有效链接，选择原文件续传');
      else if (job.state === 'waiting') job.set('paused', '已暂停');
    }
    connected(null);
  }
  byId('disconnect').onclick = () => disconnect();
  byId('pair').onsubmit = event => { event.preventDefault(); pair(remote ? {} : { pin: byId('pin').value }); };
  connected(null);
  if (internet && !secret) return disconnect('请打开完整的上传链接，包含 # 后面的部分。');
  if (internet && !watchExpiry()) return;
  if (remote) return pair({});
  const key = location.hash.slice(1);
  if (key) {
    history.replaceState(null, '', location.pathname);
    pair({ key });
  }
}

if (!document.documentElement.hasAttribute('data-internet') && ['127.0.0.1', 'localhost'].includes(location.hostname)) receiver();
else sender();
