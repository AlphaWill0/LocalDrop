import { blockSize, digest, uploadSize, type Transfer } from "./transfer";

const endpoint = "/api/transfers";
const headers = { "X-LocalDrop": "1" };
type Progress = (label: string, sent: number, id?: string, confirmed?: number) => void;

class TransferError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function decode<T>(status: number, text: string): T {
  if ([401, 403].includes(status) || text.trimStart().startsWith("<") && status === 200) {
    throw new TransferError("请刷新页面重新登录，再选择原文件继续", 401);
  }
  let data;
  try { data = JSON.parse(text); }
  catch { throw new TransferError("暂时无法连接收件箱", status); }
  if (status < 200 || status >= 300) throw new TransferError(data.error || "传输失败", status);
  return data;
}

export async function inboxRequest<T>(query = "", body?: object, signal?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 30000);
  try {
    const response = await fetch(endpoint + query, {
      headers: { ...headers, "Content-Type": "application/json" }, cache: "no-store",
      signal: controller.signal, method: body ? "POST" : "GET", body: JSON.stringify(body),
    });
    return decode<T>(response.status, await response.text());
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof TransferError) throw error;
    throw new TransferError("无法连接收件箱，联网后会自动重试", 0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

function put(id: string, offset: number, hash: string, bytes: ArrayBuffer, signal: AbortSignal, progress: Progress, blockHash?: string) {
  signal.throwIfAborted();
  const xhr = new XMLHttpRequest();
  let cancel: () => void;
  let timer: ReturnType<typeof setTimeout>;
  let sent = 0;
  let lastProgress = Date.now();
  function recover() {
    if (!document.hidden && Date.now() - lastProgress >= 15000) cancel();
  }
  function watch() {
    lastProgress = Date.now();
    clearTimeout(timer);
    timer = setTimeout(cancel, 45000);
  }
  return new Promise<Transfer>((resolve, reject) => {
    cancel = () => {
      reject(signal.reason ?? new TransferError("连接中断", 0));
      xhr.abort();
    };
    xhr.open("PUT", endpoint + "?id=" + id + "&offset=" + offset + (blockHash ? "&action=piece" : ""));
    if (blockHash) xhr.setRequestHeader("X-Block-SHA256", blockHash);
    xhr.setRequestHeader("X-LocalDrop", "1");
    xhr.setRequestHeader("X-SHA256", hash);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = ({ loaded }) => {
      if (loaded <= sent) return;
      sent = loaded;
      watch();
      progress(sent === bytes.byteLength ? "等待确认" : "正在上传", offset + sent, id, offset);
    };
    xhr.onload = () => {
      try { resolve(decode<Transfer>(xhr.status, xhr.responseText)); }
      catch (error) { reject(error); }
    };
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => reject(signal.reason ?? new TransferError("连接中断", 0));
    signal.addEventListener("abort", cancel, { once: true });
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", recover);
    watch();
    xhr.send(bytes);
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", recover);
  });
}

function wait(signal: AbortSignal, ms: number) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const visible = () => { if (!document.hidden) finish(); };
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      window.removeEventListener("online", finish);
      document.removeEventListener("visibilitychange", visible);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
    window.addEventListener("online", finish);
    document.addEventListener("visibilitychange", visible);
  });
}

const blockHashes = new WeakMap<File, string[]>();

function readBlock(blob: Blob, signal: AbortSignal) {
  const cancel = () => rejectRead(signal.reason);
  let rejectRead: (reason: unknown) => void;
  let timer: ReturnType<typeof setTimeout>;
  // A photo-library read can stall independently of the network request.
  return new Promise<ArrayBuffer>((resolve, reject) => {
    rejectRead = reject;
    signal.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => reject(new Error("读取文件超时，请保持页面在前台并重试。仍无法读取时，请重新选择原文件。")), 60000);
    blob.arrayBuffer().then(resolve, () => reject(new Error("无法读取文件，请重新选择原文件续传。")));
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  });
}

export class FileMismatchError extends Error {
  constructor() { super("与原文件不一致，请重新选择原文件"); }
}

export async function send(file: File, signal: AbortSignal, progress: Progress, expectedId?: string) {
  const { name, size } = file;
  const hashes = blockHashes.get(file) ?? [];
  blockHashes.set(file, hashes);
  // Use every block in the identity so a re-exported video cannot inherit a different file's prefix.
  for (let start = hashes.length * blockSize; start < size; start += blockSize) {
    signal.throwIfAborted();
    progress("正在识别文件", start, undefined, 0);
    hashes[start / blockSize] = await digest(await readBlock(file.slice(start, start + blockSize), signal));
  }
  signal.throwIfAborted();
  const id = await digest(new TextEncoder().encode(JSON.stringify([name, size, hashes])).buffer);
  signal.throwIfAborted();
  if (expectedId !== undefined && id !== expectedId) throw new FileMismatchError();
  let offset = 0, retries = 0;
  let small = false;
  for (;;) {
    signal.throwIfAborted();
    try {
      progress("核对已传进度", offset, id);
      let state = await inboxRequest<Transfer>("?action=start&id=" + id, { name, size }, signal);
      if (state.offset > offset) retries = 0;
      offset = state.offset;
      if (offset < size && offset % uploadSize) throw new Error("续传位置异常，请刷新页面后重试");
      // Keep full blocks for fast connections. Resume unfinished large files in smaller steps.
      small ||= offset % blockSize !== 0 || (offset > 0 && size >= 64 * 1024 * 1024);
      while (offset < size) {
        signal.throwIfAborted();
        const blockHash = hashes[Math.floor(offset / blockSize)];
        progress("正在读取下一段", offset, id);
        const bytes = await readBlock(file.slice(offset, offset + (small ? uploadSize : blockSize)), signal);
        const hash = small ? await digest(bytes) : blockHash;
        progress(small ? "正在分段上传" : "正在上传", offset, id);
        const started = Date.now();
        state = await put(id, offset, hash, bytes, signal, progress, small ? blockHash : undefined);
        if (state.offset !== offset + bytes.byteLength) throw new Error("进度异常，请重新选择原文件");
        offset = state.offset;
        if (Date.now() - started >= 10000) small = true;
        retries = 0;
      }
      if (state.status !== "ready" && state.status !== "saved") throw new Error("收件箱还未确认，请重试");
      return state;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TransferError) || ![0, 408, 409, 429, 500, 502, 503, 504, 524].includes(error.status)) throw error;
      if (error.status === 409 && retries >= 4) throw error;
      small = true;
      progress("连接中断，正在自动续传（第 " + (retries + 1) + " 次）", offset, id);
      await wait(signal, Math.min(15000, 1000 * 2 ** Math.min(4, retries++)));
    }
  }
}
