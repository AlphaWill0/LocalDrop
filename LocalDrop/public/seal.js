const encoder = new TextEncoder();

export async function invitation(secret) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error('请打开完整的上传链接，包含 # 后面的部分。');
  if (!globalThis.crypto?.subtle) throw new Error('请用 Safari 或新版浏览器打开 HTTPS 上传链接。');
  const raw = Uint8Array.from(atob(secret.replaceAll('-', '+').replaceAll('_', '/') + '='), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const auth = await crypto.subtle.digest('SHA-256', raw);
  const token = Array.from(new Uint8Array(auth), n => n.toString(16).padStart(2, '0')).join('');

  async function seal(bytes, context) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, bytes);
    const packet = new Uint8Array(iv.length + encrypted.byteLength);
    packet.set(iv);
    packet.set(new Uint8Array(encrypted), iv.length);
    return packet;
  }

  async function unseal(packet, context) {
    const params = { name: 'AES-GCM', iv: packet.subarray(0, 12), additionalData: encoder.encode(context) };
    return new Uint8Array(await crypto.subtle.decrypt(params, key, packet.subarray(12)));
  }

  return { token, seal, unseal };
}
