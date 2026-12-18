import { env } from "cloudflare:workers";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { transfers } from "@/db/schema";
import { blockSize, digest, uploadSize } from "@/lib/transfer";

export const dynamic = "force-dynamic";
const hex = /^[a-f0-9]{64}$/;
const headers = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const fail = (error: string, status = 400) => json({ error }, status);
const key = (id: string, offset: number) => "parts/" + id + "/" + offset;

// Sites restricts this shared inbox to its owner and the Mac's service client.
async function handle(request: Request) {
  const url = new URL(request.url);
  if (request.headers.get("X-LocalDrop") !== "1" || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return fail("请在自己的收件箱里操作", 403);
  }
  const bucket = env.BUCKET;
  if (!bucket) return fail("暂存空间不可用", 503);
  const db = getDb();
  const id = url.searchParams.get("id");
  const action = url.searchParams.get("action");
  const updated = Date.now();
  if (request.method === "GET" && !id) {
    if (action === "pending") {
      return json(await db.select().from(transfers).where(and(eq(transfers.cleaned, false),
        inArray(transfers.status, ["ready", "saved"]))).orderBy(asc(transfers.updated)).limit(20));
    }
    return json(await db.select().from(transfers).orderBy(desc(transfers.updated)).limit(30));
  }
  if (!id || !hex.test(id)) return fail("文件编号无效");
  const match = eq(transfers.id, id);
  if (request.method === "POST" && action === "start") {
    const { name, size } = await request.json() as { name: string; size: number };
    if (typeof name !== "string" || !name.trim() || name === "." || name === ".." ||
        /[\\/:\x00-\x1f\x7f]/.test(name) || new TextEncoder().encode(name).length > 240 ||
        !Number.isSafeInteger(size) || size < 0) return fail("请检查文件名和大小");
    await db.insert(transfers).values({ id, name, size, updated, status: size ? "uploading" : "ready" }).onConflictDoNothing();
    const [item] = await db.select().from(transfers).where(match);
    if (item.name !== name || item.size !== size) return fail("文件信息不一致", 409);
    return json(item);
  }
  const [item] = await db.select().from(transfers).where(match);
  if (!item) return fail("找不到传输记录", 404);
  if (request.method === "POST" && action === "saved") {
    const { path } = await request.json() as { path: string };
    if (typeof path !== "string" || !path || path.length > 500 || item.status === "uploading") return fail("归档回执无效");
    if (item.status === "ready") {
      await db.update(transfers).set({ status: "saved", path, updated }).where(and(match, eq(transfers.status, "ready")));
    }
    return json({ saved: true });
  }
  if (request.method === "DELETE" && action === "clean") {
    if (item.status !== "saved") return fail("请先完成归档", 409);
    const parts = await bucket.list({ prefix: "parts/" + id + "/", limit: 500 });
    if (parts.objects.length) await bucket.delete(parts.objects.map(part => part.key));
    if (!parts.truncated) await db.update(transfers).set({ cleaned: true }).where(match);
    return json({ more: parts.truncated });
  }
  const value = url.searchParams.get("offset");
  if (request.method === "GET" && value === null) return json(item);
  const offset = Number(value);
  const small = request.method === "PUT" && action === "piece";
  if (value === null || !Number.isSafeInteger(offset) || offset < 0 || offset >= item.size || offset % (small ? uploadSize : blockSize)) return fail("分块位置无效");
  const base = offset - offset % blockSize;
  const objectKey = key(id, base);
  if (request.method === "GET" && item.status === "ready") {
    const part = await bucket.get(objectKey);
    if (!part || !part.customMetadata?.sha256) return fail("找不到分块", 503);
    return new Response(part.body, { headers: { ...headers, "Content-Type": "application/octet-stream", "X-SHA256": part.customMetadata.sha256 } });
  }
  if (request.method !== "PUT" || item.status !== "uploading" || offset !== item.offset) return fail("请重新确认进度", 409);
  const length = Math.min(small ? uploadSize : blockSize, item.size - offset);
  const hash = request.headers.get("X-SHA256");
  if (!hash || !hex.test(hash) || Number(request.headers.get("content-length")) !== length) return fail("分块长度或校验信息无效");
  let bytes = await request.arrayBuffer();
  if (bytes.byteLength !== length || await digest(bytes) !== hash) return fail("分块校验失败", 422);
  const next = offset + length;
  const end = Math.min(base + blockSize, item.size);
  const blockHash = small ? request.headers.get("X-Block-SHA256") : hash;
  if (!blockHash || !hex.test(blockHash)) return fail("缺少完整分块校验信息");
  // Keep the original 4 MiB keys and hashes for existing receivers and old uploads.
  const pieceKey = (position: number) => objectKey + "/piece-" + position;
  if (next === end && offset > base) {
    const joined = new Uint8Array(end - base);
    for (let position = base; position < offset; position += uploadSize) {
      const part = await bucket.get(pieceKey(position));
      if (!part || part.size !== uploadSize) return fail("暂时无法读取已传分段", 503);
      if (part.customMetadata?.blockHash !== blockHash) return fail("原文件已变化，请重新选择", 422);
      joined.set(new Uint8Array(await part.arrayBuffer()), position - base);
    }
    joined.set(new Uint8Array(bytes), offset - base);
    bytes = joined.buffer;
  }
  if (next === end && small && await digest(bytes) !== blockHash) return fail("完整分块校验失败，请重新选择原文件", 422);
  const target = next === end ? objectKey : pieceKey(offset);
  const sha256 = next === end ? blockHash : hash;
  const written = await bucket.put(target, bytes, { onlyIf: { etagDoesNotMatch: "*" }, customMetadata: { sha256, blockHash } });
  if (!written) {
    const stored = (await bucket.head(target))?.customMetadata;
    if (stored?.sha256 !== sha256 || (next < end && stored.blockHash !== blockHash)) return fail("原文件已变化，请重新选择", 422);
  }
  const [result] = await db.update(transfers).set({ offset: next, updated, status: next === item.size ? "ready" : "uploading" })
    .where(and(match, eq(transfers.offset, offset), eq(transfers.status, "uploading"))).returning();
  if (!result) return fail("上传进度已变化", 409);
  if (next === end && offset > base) {
    const pieces = Array.from({ length: (offset - base) / uploadSize }, (_, i) => pieceKey(base + i * uploadSize));
    // The normal post-archive cleanup also covers pieces left by an interrupted request.
    await bucket.delete(pieces);
  }
  return json(result);
}

async function route(request: Request) {
  try { return await handle(request); }
  catch (error) {
    if (error instanceof SyntaxError) return fail("无法读取请求内容");
    console.error("LocalDrop 存储操作失败", error);
    return fail("暂时无法访问收件箱，请稍后重试", 503);
  }
}

export { route as GET, route as PUT, route as POST, route as DELETE };
