import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function quickTunnel(target) {
  const url = new URL(target);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    throw new Error('远程接收只能连接本机上传端口');
  }
  const binary = process.env.LOCALDROP_CLOUDFLARED || 'cloudflared';
  const child = spawn(binary, ['tunnel', '--no-autoupdate', '--url', url.origin], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  function close() {
    if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
  }
  process.once('exit', close);
  closed.then(() => process.off('exit', close));
  return new Promise((resolve, reject) => {
    let detail = '';
    const timer = setTimeout(() => {
      close();
      reject(new Error('建立临时连接超时。' + detail));
    }, 45000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new Error('接收端缺少 cloudflared，请按 README 配置远程接收组件。') : error);
    });
    closed.then(() => {
      clearTimeout(timer);
      reject(new Error('无法建立 Cloudflare 临时连接。' + detail));
    });
    const lines = createInterface({ input: child.stderr });
    lines.on('line', line => {
      if (line.includes(' ERR ')) detail = line.slice(-350);
      const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/i);
      if (!match) return;
      clearTimeout(timer);
      resolve({ origin: match[0], close, closed });
    });
  });
}
