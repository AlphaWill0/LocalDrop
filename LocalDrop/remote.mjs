import { randomBytes, timingSafeEqual } from 'node:crypto';
import { invitation } from './public/seal.js';
import { encryptedRequest } from './public/transfer.js';
import { setTimeout as delay } from 'node:timers/promises';
import { chunkSize, RequestError } from './storage.mjs';

export async function verifyUploadLink(link, signal = AbortSignal.timeout(45000)) {
  const { origin, hash } = new URL(link.url);
  const cipher = await invitation(hash.slice(1));
  let last;
  while (!signal.aborted) {
    try {
      const result = await encryptedRequest(cipher, '/api/pair', {}, { origin, signal });
      if (result.chunkSize !== chunkSize || result.expiresAt !== link.expiresAt) throw new Error('接收端回执不匹配');
      return;
    } catch (error) {
      last = error;
      if (![0, 404, 429, 502, 503, 504, 530].includes(error.status)) break;
      await delay(1500);
    }
  }
  throw new Error('无法通过公网验证上传链接。' + (last?.message ?? '连接超时'), { cause: last });
}

export async function createUploadLink(store, origin) {
  const secret = randomBytes(32).toString('base64url');
  const { token, seal, unseal } = await invitation(secret);
  const authorization = Buffer.from('Bearer ' + token);
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  const started = new Set();
  let revoked = false;

  function assertActive() {
    if (revoked || Date.now() >= expiresAt) throw new RequestError(410, '上传链接已失效，请用新链接重新选择原文件续传。');
  }

  async function handle(req, readBody) {
    const path = req.url;
    const pair = path === '/api/pair' && req.method === 'POST';
    const start = path === '/api/upload/start' && req.method === 'POST';
    const chunk = path === '/api/upload/chunk' && req.method === 'PUT';
    const finish = path === '/api/upload/finish' && req.method === 'POST';
    if (!pair && !start && !chunk && !finish) throw new RequestError(404, '页面不存在');
    assertActive();
    const supplied = Buffer.from(req.headers.authorization ?? '');
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
      throw new RequestError(401, '上传链接无效，请重新打开完整链接。');
    }
    const packet = await readBody(req, (chunk ? chunkSize : 0) + 2048 + 28);
    let plain;
    try { plain = Buffer.from(await unseal(packet, path)); }
    catch (error) {
      if (error.name !== 'OperationError') throw error;
      throw new RequestError(400, '无法验证加密数据，请重新打开上传链接。');
    }
    const end = plain.indexOf(10);
    if (end < 0 || end > 2047 || (!chunk && end + 1 !== plain.length)) throw new RequestError(400, '数据格式无效');
    let info;
    try { info = JSON.parse(plain.toString('utf8', 0, end)); }
    catch { throw new RequestError(400, '无法读取文件信息'); }
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new RequestError(400, '文件信息无效');
    assertActive();
    let result;
    if (pair) result = { chunkSize, expiresAt };
    else if (start) {
      const { offset, hashes, path } = await store.start(info);
      started.add(info.id);
      result = { offset, hashes, path };
    } else {
      if (!started.has(info.id)) throw new RequestError(409, '请先确认文件进度');
      result = chunk ? await store.append(info.id, info.offset, plain.subarray(end + 1), info.hash)
        : await store.finish(info.id);
    }
    // Bind a reply to the random IV of this request, including after a retry.
    const context = path + ':' + packet.subarray(0, 12).toString('base64');
    const reply = await seal(Buffer.from(JSON.stringify(result)), context);
    return { sealed: Buffer.from(reply).toString('base64') };
  }

  return { url: origin + '/#' + secret, expiresAt, handle, revoke() { revoked = true; } };
}
