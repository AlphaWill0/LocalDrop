<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

![LocalDrop transfer illustration showing a video resuming and a 3D model saved to the inbox](docs/localdrop.svg)

# LocalDrop

**Your agent has the task. The footage is still on your phone.**

“Cut this interview into a 30-second trailer.” The message reaches the agent on your studio Mac in seconds. The 8 GB recording is still on your iPhone. It exceeds the chat attachment limit, the upload keeps dropping on hotel Wi-Fi, and nobody is at the Mac to accept a transfer.

**LocalDrop gets the original file onto the computer where your agent runs.** Set up a [private inbox](LocalDrop-Inbox/README.md) once. Then open it in a browser, pick footage from Photos or drag in a 3D project from your laptop. Uploads resume from the last confirmed chunk. If the Mac is asleep, it picks up the file when it reconnects.

Once the receipt says **已存到 Mac** (Saved to Mac), tap **复制给助手** (Copy for agent) and paste the path into your conversation. An agent with access to that folder can open the exact file. Only the path needs to go through chat.

**[Download ZIP](https://github.com/AlphaWill0/LocalDrop/archive/refs/heads/main.zip)** · [Receiver guide](LocalDrop/README.md) · [Private inbox setup](LocalDrop-Inbox/README.md) · [License and attribution](#license-and-attribution)

## When a 12-minute video stalls at 56 MB

An iPhone upload showed **56 MB of 2.1 GB** for hours. The agent had the editing instructions, but the Mac had no video to open. The confusing part was deciding whether to wait or start over. **云端已收** (Received by the cloud) tells you how much the inbox has saved. That number can still be there long after the sending tab has closed.

| What the private inbox shows | What to do |
| --- | --- |
| 正在识别文件 (Checking the file) or 等待云端确认 (Waiting for confirmation) | Keep Safari in front and the phone unlocked. Reading the original and sending bytes can both take time before the cloud counter advances. |
| 本页未在上传 (This tab is idle) | Check whether another tab is sending. If none is, tap **选原文件续传** (Resume with original) beside the record and select the same unedited file. Watch for **56 MB → 57 MB → 58 MB** after verification. |
| 已上传，等待 Mac 取件 (Waiting for pickup) | The site has the whole file. You can close the tab once the rest of the batch has uploaded. **已存到 Mac** confirms the agent can use the saved copy. |

The [private inbox](LocalDrop-Inbox/README.md#recover-an-interrupted-upload) switches to 1 MiB pieces on slow connections and when resuming large files. If a reply gets lost, the browser asks the site how much it kept before sending more.

## Try it on the same Wi-Fi

The receiving computer needs [Node.js 20 or later](https://nodejs.org/). Local transfers work without an npm install or an account. The sender only needs a browser. The interface and folder names are in Chinese, so the steps below include the labels you will see.

1. **Start the receiver.** Unzip the download outside `~/LocalDrop/`, the default inbox. On macOS, double-click `LocalDrop/LocalDrop.command`. On any supported computer, run these commands from the extracted repository root and open the local address printed in the terminal.

   ```sh
   cd LocalDrop
   node server.mjs
   ```

2. **Pair your device.** Scan the QR code on the receiver with your phone. On a laptop, open the sender address (发送地址) and enter the six-digit code (配对码). The address `127.0.0.1` always points to the device you are using.
3. **Send a file.** Choose Photos & Videos (照片和视频), browse Files (选择文件), or drop files into the browser. Wait for Delivered (已送达), then open the inbox (打开收件箱) on the receiver. Press Ctrl+C in the terminal when you are done receiving.

## Where files land

LocalDrop sorts files by type and local date. If two files share a name, it adds a number to keep both. The receipt includes that number, so your agent can tell the two versions apart.

```text
~/LocalDrop/
├── 视频/2026-01-01/Coastline.mov
├── 3D模型/2026-01-01/Chair.glb
└── 图片/2026-01-01/Studio.heic
```

Set `LOCALDROP_DIR` before starting if you want a different inbox. Keep it outside the source tree. For models with textures or linked assets, send the project as one ZIP to preserve its directory structure.

## Sending from somewhere else

| When to use it | One-time setup | What happens to the file |
| --- | --- | --- |
| Your computer may be asleep | [Deploy your own private inbox](LocalDrop-Inbox/README.md) and configure pickup | The site holds chunks until the computer verifies and saves them. |
| Your computer is awake and online | Install cloudflared on the receiver, then run `node server.mjs --public-link` from `LocalDrop/` | A temporary tunnel forwards uploads. The full link works for up to 24 hours. |

The private inbox may ask you to sign in with the ChatGPT account that owns the site. You can close the page once the **whole batch** has uploaded. **已上传，等待 Mac 取件** means the file is waiting in the cloud. **已存到 Mac** confirms it is on disk. This repository provides the template, and each recipient hosts their own inbox.

## Large transfers and privacy

- **Keep Safari in the foreground.** iOS may suspend a background tab. Uploads use chunks of up to 4 MiB with SHA-256 verification and retry automatically. If the tab closes, reconnect and select the same original file to resume.
- **Use local HTTP only on a trusted network.** Never forward the receiver port to the internet. Keep pairing codes, QR codes and complete upload links private. Anyone with a valid invitation can upload.
- **Know what the site retains.** The private inbox uses HTTPS and can read staged files. It removes chunks after confirmed delivery. Unfinished uploads and receipt details such as names, sizes, timestamps and relative paths can remain. Keep deployment settings, credentials, logs and inbox contents out of Git.

The receiver can also [import local files and direct HTTPS downloads](LocalDrop/README.md#import-files). See [development and testing](LocalDrop/README.md#development-and-testing) to run the suites locally.

## License and attribution

**Every use of LocalDrop requires credit to the original repository.** The [LocalDrop Attribution License](LICENSE) covers personal, internal and commercial use, including modified versions, integrations and hosted services. Keep the license with copies. If others use your deployment or integration, make the credit easy for them to find in the interface or documentation.

Copy this credit into your README, About page or third-party notices.

> LocalDrop by AlphaWill0 - <https://github.com/AlphaWill0/LocalDrop>

For personal use, keeping the included license with the tool is sufficient. The attribution requirement does not apply to the files you transfer or the work you make from them.
