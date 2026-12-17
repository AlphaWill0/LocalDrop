import { createRequire } from 'node:module';
import { category } from './categories.mjs';

const require = createRequire(import.meta.url);
const downloadLabel = /^(?:download(?: all| a copy| photos and videos| photos| videos)?|下载(?:全部|副本|照片和视频|照片|视频)?|全部下载|下載(?:全部|副本|照片和影片|照片|影片)?|全部下載)$/i;
const originalLabel = /^(?:unmodified originals?|originals?|未修改的原片|未修改的原件|原片|原件|未修改的原始檔)$/i;

export function isPhotosLink(url) {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    /^(?:(?:www|share)\.)?icloud\.com(?:\.cn)?$/i.test(url.hostname) &&
    /^\/(?:photos|sharedalbum)(?:\/|$)/i.test(url.pathname);
}

export function browserEngine() {
  try {
    return require('playwright').chromium;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('iCloud 取件需要 Playwright，请按 README 安装可选的浏览器组件');
  }
}

function control(frame, name) {
  return frame.getByRole('button', { name }).or(frame.getByRole('link', { name }))
    .or(frame.getByRole('menuitem', { name })).filter({ visible: true }).first();
}

export async function receivePhotos(page, url, save, report = () => {}) {
  if (!isPhotosLink(url)) throw new Error('请提供 iCloud 照片分享链接');
  const downloads = [];
  page.on('download', file => downloads.push(file));
  report('正在打开 iCloud 分享页');
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const deadline = Date.now() + 90000;
  let clicked, originalSelected = false;
  while (!downloads.length && Date.now() < deadline) {
    if (!isPhotosLink(new URL(page.url()))) throw new Error('已离开 iCloud 照片分享页，无法自动取件');
    for (const frame of page.frames()) {
      const location = new URL(frame.url());
      if (!isPhotosLink(location) && location.origin !== new URL(page.url()).origin) continue;
      if (await frame.getByText(/^(?:This link has expired[.!]?|此链接已过期|此連結已過期)$/i).first().isVisible()) {
        throw new Error('iCloud 链接已过期，请重新分享');
      }
      if (await frame.getByText(/^(?:Shared photos not available|共享照片不可用|共享的照片不可用|無法取得共享的照片)[。.!]?$/i).first().isVisible()) {
        throw new Error('iCloud 共享照片不可用，可能已停止共享或没有访问权限，请检查链接后重新分享');
      }
      const original = control(frame, originalLabel);
      if (!originalSelected && await original.isVisible()) {
        await original.click({ timeout: 5000 });
        originalSelected = true;
        clicked = undefined;
        break;
      }
      const dialog = frame.getByRole('dialog').filter({ visible: true }).last();
      const scope = await dialog.isVisible() ? dialog : frame;
      const button = control(scope, downloadLabel);
      if (await button.isVisible()) {
        const kind = scope === frame ? 'page' : 'dialog';
        if (!clicked || (clicked === 'page' && kind === 'dialog')) {
          await button.click({ timeout: 5000 });
          clicked = kind;
          break;
        }
      }
    }
    if (!downloads.length) await page.waitForTimeout(300);
  }
  if (!downloads.length) throw new Error('iCloud 未开始下载，请检查分享是否有效、是否已上传完成或需要登录');
  report('正在下载 iCloud 分享的文件');
  const results = [];
  for (const file of downloads) {
    const name = file.suggestedFilename();
    if (!['视频', '图片', '压缩包'].includes(category(name)) || /[/\\:\x00-\x1f]/.test(name)) {
      throw new Error('iCloud 返回了无法识别的文件，请检查分享内容');
    }
    const path = await file.path();
    if (!path) throw new Error('iCloud 文件未下载完成');
    results.push(await save(path, name));
  }
  return results;
}

export async function importPhotos(url, save, report) {
  const browser = await browserEngine().launch();
  try {
    const page = await browser.newPage({ acceptDownloads: true, locale: 'en-US' });
    return await receivePhotos(page, url, save, report);
  } finally {
    await browser.close();
  }
}
