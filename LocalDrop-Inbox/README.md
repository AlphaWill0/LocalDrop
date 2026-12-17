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
