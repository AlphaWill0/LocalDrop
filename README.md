<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

![LocalDrop transfer illustration showing a video resuming and a 3D model saved to the inbox](docs/localdrop.svg)

# LocalDrop

**Send large files from a browser to your computer.** Pick a long video from iPhone Photos or drag a 3D model from your laptop. If the connection drops, LocalDrop resumes from the last confirmed chunk. Your computer files each delivery by type and date, keeping both copies when names collide.

**[Download ZIP](https://github.com/AlphaWill0/LocalDrop/archive/refs/heads/main.zip)** · [Receiver guide](LocalDrop/README.md) · [Private inbox setup](LocalDrop-Inbox/README.md)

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
