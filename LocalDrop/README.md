# LocalDrop receiver guide

**English** · [简体中文](README.zh-CN.md) · [Overview](../README.md) · [Private inbox setup](../LocalDrop-Inbox/README.md) · [Attribution required](../LICENSE)

LocalDrop by AlphaWill0 - <https://github.com/AlphaWill0/LocalDrop>

Run the commands in this guide from the **LocalDrop/** subdirectory on the receiving computer. You need [Node.js 20 or later](https://nodejs.org/). A phone or laptop sending files needs only a browser. The interface uses Chinese labels, shown alongside their English translations below.

| Where are you sending from? | Start here |
| --- | --- |
| The same home or studio network | [Pair on your local network](#pair-on-your-local-network) |
| A different network, with your computer online | [Create a temporary link](#create-a-temporary-link) |
| Away from a computer that may be asleep | [Use a private inbox](#use-a-private-inbox) |
| A download link or a file already on the computer | [Import files](#import-files) |

## Pair on your local network

1. Connect both devices to the same trusted network. Double-click `LocalDrop.command` on macOS or run `node server.mjs`. No npm install is needed. Keep the computer awake and the process running.
2. On the receiver, open the local URL printed in the terminal, normally `http://127.0.0.1:8787/`. Allow incoming connections on your trusted network if macOS prompts you.
3. On iPhone, scan the QR code with Camera. On a laptop, open the sender address (发送地址) in a browser and enter the six-digit pairing code (配对码). Opening the loopback address on your phone would point back to the phone itself.
4. Choose Photos & Videos (照片和视频) or Files (选择文件). You can select several files or drag them onto a desktop browser. Uploads start as soon as you select files.
5. Wait for Delivered (已送达) or Already in inbox (已在收件箱) for each file. On the Mac, choose Open inbox (打开收件箱). Press Ctrl+C in the terminal to stop receiving. Closing the browser leaves the server running. Restarting it changes the pairing code and QR code.

Local HTTP traffic is unencrypted. Use a trusted network, keep the QR code and pairing code private, and never forward the port to the internet. The sender cannot browse the receiver's files.

## Create a temporary link

Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) on the receiving computer. On macOS with Homebrew, run `brew install cloudflared`. If the executable is outside your PATH, set `LOCALDROP_CLOUDFLARED` to its absolute path. Stop other receiver instances using the same inbox, then run the following command.

```sh
node server.mjs --public-link
```

Wait for the connection check. Send the full HTTPS link shown in the terminal privately, or choose Copy full link (复制完整链接) on the receiver. Keep everything after the `#`. The sender opens the link in a browser and selects files without a pairing code. Files selected during connection wait for verification before upload.

Keep the computer awake, connected and running. **Anyone with the complete link can upload for up to 24 hours.** Choose Disable link (停用链接) or press Ctrl+C to stop earlier. Stopping the tunnel invalidates the link and leaves delivered files intact.

The browser removes the key from the address bar after opening the link. A refresh in the same tab can reconnect. If the tab closes, reopen the original complete link. If it expires, create another link on the same computer with the same inbox and reselect the original file.

A [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) forwards a separate upload port. The management page stays on the receiver. The browser uses the link key to encrypt filenames, chunks and upload details and to verify receipts. Cloudflare serves the page and scripts, and network providers can observe timing and traffic volume. Tunnel availability and speed can vary.

## Use a private inbox

[Deploy your own private site and configure pickup](../LocalDrop-Inbox/README.md) once. Starting the local server alone does not create a hosted inbox. Keep access restricted to your account. Everyone admitted to the site shares its queue and receipts.

1. Open the site's address in Safari and sign in with the account that owns it. To keep it handy, choose **Share → Add to Home Screen**. On a laptop, open the same address and drag files onto the page.
2. Select your files and keep the page in the foreground. If the page closes, reopen it and choose **选原文件续传** (Resume with original) beside the unfinished transfer. A different file triggers a mismatch warning. If no record was created, choose the original from the main picker.
3. Wait for **本批文件已全部上传，可以关闭页面。** before closing the tab. At that point the whole batch has reached the site. Your computer can collect it later.

| Receipt | Meaning |
| --- | --- |
| 云端已收 | The site has confirmed this much data. Bytes marked 已发送 may still be in flight. |
| 本页未在上传 | This tab is idle. If no other tab is sending, [resume with the original file](../LocalDrop-Inbox/README.md#recover-an-interrupted-upload). |
| 已上传，等待 Mac 取件 | Uploaded to the site and waiting for pickup. |
| 已存到 Mac | Verified and saved on the computer. The receipt shows the archived path. |
| 复制给助手 | Copies the relative path, including any suffix added for duplicate names. Paste it only where you intend to share it. |

The site can read staged content. It removes chunks after the computer acknowledges delivery. Incomplete uploads and receipt metadata can remain. The pickup process makes outbound requests and needs no inbound port. Run one pickup process per inbox.

On a Mac with the service already installed, leave `LOCALDROP_SITE` unset and double-click `LocalDrop-Remote.command` or run `node server.mjs --remote` to restart pickup. See the [setup guide](../LocalDrop-Inbox/README.md) for foreground pickup, login service installation and removal.

## Resume a large transfer

- **Stay on the page.** Safari may suspend uploads if you lock the phone or change apps. The sender requests a screen wake lock when supported. If Photos exports a different version each time, save the original to Files and select that exact copy on every attempt.
- **Wait for confirmation.** Direct transfers use chunks up to 4 MiB. The receiver checks SHA-256 and writes each chunk before acknowledging it. The progress bar includes bytes in flight, so it can move back to the last confirmed offset on reconnect.
- **Let retries work.** Direct uploads retry after 90 seconds without new progress or acknowledgement. A slow chunk can take longer as long as progress continues. Retry delays reach 15 seconds. Restoring connectivity or returning to the foreground can trigger an earlier retry.
- **Resume a paused file.** Choose Pause (暂停) and then Resume (继续). Disconnecting pauses the active file and queue. After reconnecting, choose Resume for those jobs. After a receiver restart, enter the new pairing code. After closing the page, reselect the same original.
- **Keep model assets together.** Send a standalone GLB, STL or USDZ directly. Zip a project with textures or linked assets to preserve its relative paths.

## Import files

The receiver service can be stopped for imports. Double-click `LocalDrop-Import.command` on a Mac, or run the importer directly. Replace these examples with your own source.

```sh
node import.mjs 'https://example.org/model.glb'
node import.mjs '/path/to/video.mov'
```

For private links, pipe or redirect one URL or file path per line into the importer, for example `node import.mjs < sources.txt`. Keep that file outside the repository. The importer reads the list when the input stream closes. Running `node import.mjs` alone in an interactive terminal prints usage and exits. Local imports copy the file and preserve the original.

An HTTPS URL must return the file directly with a known length. Login screens and preview pages will not work. With the same URL, a strong ETag and byte-range support, the importer can resume at a confirmed chunk. A changed URL starts a new download. Without reliable version information, the importer may download from the beginning and compare chunks before reusing a matching prefix. Existing versions stay intact. After a long interruption, submit the original link again.

### Optional iCloud Photos import

If iCloud Photos is already enabled, look for **Copy iCloud Link** in the Photos share sheet or **iCloud Link** under Options. If it is unavailable, use the browser uploader. Copying a video itself does not create a link. Treat the link as private and stop sharing when finished.

For this experimental importer, install the optional browser components once in this directory.

```sh
npm install --include=optional
npx playwright install chromium --only-shell
```

Pass the shared link to the importer. It opens an isolated browser, selects unmodified originals when available and imports completed downloads. Apple controls the delivered format, which may be a ZIP. Interrupted downloads may need to restart. If the link expires, requires sign-in or the page changes, use the original file in the browser uploader instead.

## Find a delivery

The default inbox is `~/LocalDrop/`. Keep the source code in a separate directory. The receiver groups files by extension and local date, for example `~/LocalDrop/视频/2026-01-01/Coastline.mov`. Name collisions get a numeric suffix. Different entry points or download links may create separate copies.

Recent deliveries (最近接收) shows up to 20 unchanged files still in place, including imports and background pickups. Copy path (复制路径) copies a local path. LocalDrop does not send files to a chat automatically.

```sh
node server.mjs --latest
node server.mjs --latest 视频
```

The first command prints the latest intact file's absolute path. The second finds the latest video even if it has fallen out of the recent list. A missing match returns a nonzero exit code. Use the same `LOCALDROP_DIR` as the receiver. Available categories are 视频 (video), 图片 (images), 3D模型 (3D models), 音频 (audio), 文档 (documents), 压缩包 (archives) and 其他 (other).

The hidden `.localdrop/` directory holds partial data, resume state and duplicate detection records. Incomplete transfers use disk space. Stop all writers before moving this directory, and do so only if you no longer need the records or partial uploads.

## Troubleshooting and settings

If the phone cannot connect, check the sender address, local network permission, guest Wi-Fi isolation and VPN settings. Restart the receiver and scan again after a network or address change. The receiver selects a private IPv4 address outside tunnel interfaces. Use `LOCALDROP_IP` to select another local network address, `LOCALDROP_PORT` to change the port and `LOCALDROP_DIR` to choose a local filesystem that supports hard links.

```sh
LOCALDROP_DIR="$HOME/Downloads/LocalDrop" LOCALDROP_PORT=8899 node server.mjs
```

## Development and testing

Run these commands from this directory. The core tests use temporary inboxes. The browser tests require the optional Playwright setup above. Use Node.js 24 for the private inbox sender tests, which mock requests.

```sh
node --test
LOCALDROP_BROWSER_TEST=1 node --test
node --test ../LocalDrop-Inbox/test/send.test.mjs
```

To check the private site's mobile layout, start a local preview in a complete Sites project. Use its actual loopback port in the command below. The suite mocks the transfer API and checks batch completion, original-file selection and receipt paths.

```sh
LOCALDROP_INBOX_PREVIEW=http://127.0.0.1:5198/ node --test test/inbox-browser.test.mjs
```

Share only source, launchers, dependency manifests, documentation and tests. Keep your deployment configuration, uploads, logs, service credentials and pairing details private.
