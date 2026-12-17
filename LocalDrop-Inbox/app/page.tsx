"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Box, CheckCircle2, CloudCheck, File, Files, FolderOpen, Image, Images, Inbox, LockKeyhole, Monitor, Pause, Play, RotateCw, Video } from "lucide-react";
import { FileMismatchError, inboxRequest, send } from "@/lib/send";
import type { Transfer } from "@/lib/transfer";

type Job = {
  key: string;
  file: File;
  state: "waiting" | "sending" | "paused" | "failed";
  message: string;
  id?: string;
  sent: number;
  confirmed: number;
  abort?: AbortController;
};

function format(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { i++; bytes /= 1024; }
  return Number(bytes.toFixed(1)) + " " + units[i];
}

function iconFor(name: string) {
  const kind = name.toLowerCase().split(".").pop() || "";
  return /^(mov|mp4|mkv|avi|m4v|webm|3gp|mpe?g)$/.test(kind) ? Video : /^(heic|heif|png|jpe?g|gif|webp|avif|tiff?|dng)$/.test(kind) ? Image : /^(obj|glb|stl|usdz|blend|fbx|gltf)$/.test(kind) ? Box : File;
}

function FileIcon({ name }: { name: string }) {
  const Icon = iconFor(name);
  return <span className="fileIcon"><Icon size={21} /></span>;
}

function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let disposed = false, requesting = false;
    let lock: WakeLockSentinel | undefined;
    async function keepAwake() {
      if (document.hidden || requesting || (lock && !lock.released)) return;
      requesting = true;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (disposed || document.hidden) await next.release();
        else lock = next;
      } catch (error) {
        console.warn("无法保持屏幕常亮，上传时请避免锁屏。", error);
      } finally { requesting = false; }
    }
    void keepAwake();
    document.addEventListener("visibilitychange", keepAwake);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", keepAwake);
      void lock?.release().catch(error => console.warn("无法释放屏幕常亮请求。", error));
    };
  }, [active]);
}

function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
    } catch {
      window.prompt("浏览器未允许复制，请手动复制归档路径", path);
    }
  }
  return <button className="plain" onClick={copy} aria-live="polite">{copied ? "已复制" : "复制给助手"}</button>;
}

export default function Home() {
  const media = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const queue = useRef<Job[]>([]);
  const running = useRef(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [complete, setComplete] = useState(false);
  useWakeLock(jobs.some(job => job.state === "sending"));
  const [recent, setRecent] = useState<Transfer[] | null>(null);
  const [notice, setNotice] = useState("");
  const [dropError, setDropError] = useState("");
  const [over, setOver] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++requestId.current;
    setRefreshing(true);
    try {
      const list = await inboxRequest<Transfer[]>();
      if (seq !== requestId.current) return;
      setRecent(list);
      setNotice("");
    } catch (error) {
      if (seq === requestId.current) setNotice(error instanceof Error ? error.message : "暂时无法读取记录");
    } finally {
      if (seq === requestId.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const visible = () => { if (!document.hidden) void refresh(); };
    visible();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", visible);
    };
  }, [refresh]);
  useEffect(() => {
    if (refreshing) return;
    const pending = recent?.some(item => item.status === "ready");
    const timeout = setTimeout(() => { if (!document.hidden) void refresh(); }, pending || notice ? 6000 : 30000);
    return () => clearTimeout(timeout);
  }, [recent, refreshing, notice, refresh]);

  function repaint() { setJobs(queue.current.map(job => ({ ...job }))); }
  async function pump() {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const job = queue.current.find(j => j.state === "waiting");
        if (!job) return;
        const controller = new AbortController();
        job.abort = controller;
        job.state = "sending";
        repaint();
        try {
          const receipt = await send(job.file, controller.signal, (message, sent, id, confirmed) => {
            job.message = message;
            job.sent = sent;
            job.confirmed = confirmed ?? sent;
            if (id) job.id = id;
            repaint();
          }, job.id);
          queue.current = queue.current.filter(j => j !== job);
          if (!queue.current.length) setComplete(true);
          ++requestId.current;
          setRecent(rows => [receipt, ...(rows ?? []).filter(r => r.id !== receipt.id)]);
          void refresh();
        } catch (error) {
          if (error instanceof FileMismatchError) {
            queue.current = queue.current.filter(j => j !== job);
            setDropError(error.message);
            continue;
          }
          job.state = controller.signal.aborted ? "paused" : "failed";
          job.message = job.state === "paused" ? "已暂停" : error instanceof Error ? error.message : "上传失败";
          job.sent = job.confirmed;
        } finally { job.abort = undefined; repaint(); }
      }
    } finally { running.current = false; }
  }
  function enqueue(selected: FileList | null, id?: string) {
    if (!selected?.length) return;
    setDropError("");
    setComplete(false);
    for (const file of Array.from(selected)) {
      queue.current.push({ key: crypto.randomUUID(), file, id, message: "等待上传", state: "waiting", sent: 0, confirmed: 0 });
    }
    repaint();
    void pump();
  }
  function toggle(key: string) {
    const job = queue.current.find(j => j.key === key);
    if (!job) return;
    if (job.abort) return job.abort.abort();
    job.state = job.state === "waiting" ? "paused" : "waiting";
    job.message = job.state === "paused" ? "已暂停" : "等待上传";
    repaint();
    void pump();
  }
  const history = recent?.filter(item => !jobs.some(job => job.id === item.id));
  return <>
    <header><div className="bar"><strong><span className="mark"><Inbox size={21} /></span>LocalDrop</strong><span className="private"><LockKeyhole size={15} />仅自己可见</span></div></header>
    <main>
      <div className="intro"><h1>发送到 Mac</h1><p>选好文件就开始上传，Mac 收到后按类型和日期归档。</p></div>
      <section className={"drop" + (over ? " over" : "")} aria-label="上传文件"
        onDragOver={e => { e.preventDefault(); setOver(true); }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={e => {
          e.preventDefault(); setOver(false);
          if (Array.from(e.dataTransfer.items).some(i => i.webkitGetAsEntry?.()?.isDirectory)) return setDropError("请先将文件夹压缩为 ZIP，再拖到这里。");
          enqueue(e.dataTransfer.files);
        }}>
        <div className="art" aria-hidden="true"><span><Image /></span><span><Box /></span><span><Video /></span></div>
        <h2>{over ? "松开即可上传" : <><span className="desktop">把文件拖到这里</span><span className="mobile">选择要发送的文件</span></>}</h2>
        <div className="actions"><button className="primary" onClick={() => files.current?.click()}><FolderOpen />选择文件</button><button onClick={() => media.current?.click()}><Images />照片和视频</button></div>
        <input ref={files} type="file" multiple hidden aria-label="文件" onChange={e => { enqueue(e.target.files); e.target.value = ""; }} />
        <input ref={media} type="file" accept="image/*,video/*" multiple hidden aria-label="相册" onChange={e => { enqueue(e.target.files); e.target.value = ""; }} />
        <p className="hint">支持多选和断点续传。上传时请保持页面在前台。</p>
      </section>
      {dropError && <p role="alert">{dropError}</p>}
      {complete && !jobs.length && !dropError && <p className="complete" role="status"><CheckCircle2 size={20} />本批文件已全部上传，可以关闭页面。</p>}
      <div className="heading"><h2>传输记录</h2><button className="plain" onClick={refresh} disabled={refreshing}><RotateCw size={16} />刷新</button></div>
      {notice && <p role="alert">{notice}</p>}
      <section className="list" aria-label="传输记录">
        {jobs.map(job => {
          const stop = job.state === "sending" || job.state === "waiting";
          const percent = job.file.size ? Math.min(99, Math.floor(100 * job.sent / job.file.size)) : 0;
          return <div className="row" key={job.key}><FileIcon name={job.file.name} /><div className="meta"><b>{job.file.name}</b>
            <p className={job.state === "failed" ? "error" : ""}>{job.message} · {percent}% · {format(job.file.size)}</p><progress value={percent} max={100} aria-label={job.file.name} /></div>
            <button className="plain" onClick={() => toggle(job.key)}>{stop ? <Pause /> : <Play />}{stop ? "暂停" : job.state === "failed" ? "重试" : "继续"}</button></div>;
        })}
        {history?.map(row => <div className="row" key={row.id}><FileIcon name={row.name} /><div className="meta"><b>{row.name}</b>
          <p>{format(row.size)} · {new Date(row.updated).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
          {row.status === "saved" ? <p className="saved"><CheckCircle2 />已存到 Mac · {row.path}</p> : row.status === "ready" ? <p className="ready"><CloudCheck />已上传，等待 Mac 取件。</p> : <p>已上传 {format(row.offset)}，重新选择原文件可续传</p>}
        </div>
        {row.status === "uploading" && <>
          <button className="plain" onClick={() => document.getElementById("resume-" + row.id)?.click()}>选原文件</button>
          <input id={"resume-" + row.id} type="file" hidden aria-label={"续传 " + row.name}
            accept={[Video, Image].includes(iconFor(row.name)) ? "image/*,video/*" : undefined}
            onChange={e => { enqueue(e.target.files, row.id); e.target.value = ""; }} />
        </>}
        {row.status === "saved" && row.path && <CopyPath path={row.path} />}
        </div>)}
        {!jobs.length && !history?.length && !notice && <div className="empty"><Files size={26} />{recent ? "还没有传输记录" : "正在读取传输记录…"}</div>}
      </section>
      <footer><Monitor size={16} />文件暂存在私有云端，Mac 确认归档后自动清除云端分块。</footer>
    </main>
  </>;
}
