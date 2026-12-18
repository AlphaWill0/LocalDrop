# Private inbox setup

**English** · [简体中文](README.zh-CN.md) · [Back to LocalDrop](../README.md) · [Attribution required](../LICENSE)

LocalDrop by AlphaWill0 - <https://github.com/AlphaWill0/LocalDrop>

Use this optional template to send files while your computer is asleep. A private ChatGPT Site holds the upload until your computer reconnects. For direct transfers, skip this setup and use the [receiver guide](../LocalDrop/README.md).

> [!IMPORTANT]
> Create a separate **private** site for each recipient. The app relies on the hosting platform to authenticate requests before they reach the API. Everyone with access shares the same queue and receipts. Never expose this API through an unauthenticated Worker or a public site.

## 1. Create the site

You need a Sites account with Vinext, Cloudflare Workers, D1, R2 and service access. The computer that collects files needs Node.js 20 or later.

1. Start a private Vinext project on Cloudflare Workers in Sites. Keep the new project's build scripts, runtime, dependencies and deployment settings. This directory contains application source and database migrations only.
2. Merge `app/`, `lib/`, `db/`, `drizzle/`, `public/` and `cloudflare-env.d.ts` into the project at the same relative paths. Confirm that it includes `lucide-react` and `drizzle-orm` and maps `@/` to the project root.
3. Bind a fresh D1 database as `DB` and an R2 bucket as `BUCKET`. Apply [migration 0000](drizzle/0000_closed_sister_grimm.sql) followed by [migration 0001](drizzle/0001_powerful_lady_mastermind.sql) once. Skip this step if the deployment already applied both migrations.
4. Publish with access restricted to your account. Open the site in a signed-out browser and confirm that it requires sign-in before uploading anything. Keep deployment settings outside this repository.

## 2. Connect the receiver

In the repository's `LocalDrop/` directory, set `LOCALDROP_SITE` to the site's HTTPS origin, without a path or trailing slash. Files go to `~/LocalDrop/` by default. If your checkout is there, set `LOCALDROP_DIR` to a separate folder before starting pickup.

Have your credential manager or authorized deployment environment pipe the site service credential to the install or foreground command over standard input, then close the stream. Keep credentials out of arguments, source files, chat and logs. Run only one pickup process for each inbox.

| Task | Command from the receiver directory |
| --- | --- |
| Start automatically at macOS login | `node service.mjs install` |
| Run in the foreground on any supported system | `node pickup.mjs` and leave it running |
| Remove the macOS service and Keychain entry, keeping saved files | `node service.mjs uninstall` |

The macOS service uses the current user's login Keychain. If it is locked, pickup can start with the credential in memory and save it after unlock. Repeat setup if the process exits, you log out or the computer restarts before the credential is saved.

## 3. Verify a delivery

Upload a small, non-sensitive file. **已上传，等待 Mac 取件** means the site has the file. **已存到 Mac** means the computer has saved it. Run `node server.mjs --latest` in the receiver directory with the same inbox setting and open the reported file to check its contents.

Uploads use HTTPS. The site can read staged data. It clears chunks after the receiver acknowledges the archive, while receipts retain the filename, size, timestamps and relative path. Incomplete uploads also use cloud storage.

## Recover an interrupted upload

**Check the sending tab first.** A record can show **云端已收 56 MB** (56 MB saved) even after Safari has closed. The Mac can only collect a complete file. If the number is still climbing in another tab, leave that tab open and keep the phone unlocked.

1. **If the tab is idle** (本页未在上传) and no other tab is sending, tap **选原文件续传** beside the record. Select the same unedited original. For a paused job, tap **继续** instead.
2. **While the file is being checked** (正在识别文件), the browser reads the original to verify its contents. This can take time without increasing the cloud counter. If a read stalls for 60 seconds, tap **重试** after the timeout. If Photos keeps exporting a different version, use the exact original from Files. A changed copy cannot resume the old transfer.
3. **Watch the cloud counter.** Bytes marked **已发送** have left the browser and may still be awaiting confirmation. After 45 seconds without upload progress or a reply, the page retries and checks the saved offset. iOS can suspend the page, so keep Safari in the foreground until the whole batch finishes.

On slow connections, after a retry, or when resuming a file of at least 64 MiB from a saved offset, the browser sends pieces of up to 1 MiB. The site verifies each piece and reassembles the original SHA-256-checked blocks of up to 4 MiB. Existing receivers and partial uploads keep working. When upgrading a site, deploy the page and API together and keep the existing database and bucket.
