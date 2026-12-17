<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

![LocalDrop 示意图，一段视频正在续传，一个 3D 模型已归档](docs/localdrop.svg)

# LocalDrop

用浏览器把手机或笔记本上的大文件传到自己的电脑。直接从 iPhone 相册选一段长视频，或从笔记本拖入一个 3D 模型。网络中断后可以续传，收件端按类型和本地日期自动归档，重名文件不会互相覆盖。

**[下载源码 ZIP](https://github.com/AlphaWill0/LocalDrop/archive/refs/heads/main.zip)** · [接收端手册](LocalDrop/README.zh-CN.md) · [私有收件箱部署](LocalDrop-Inbox/README.zh-CN.md)

## 先用同一个 Wi-Fi 试一下

接收电脑需要 [Node.js](https://nodejs.org/) 20 或更高版本。局域网直传无需安装 npm 依赖，发送设备只需浏览器。

1. 从 GitHub 的 **Code → Download ZIP** 下载并解压。在 Mac 上双击 `LocalDrop/LocalDrop.command`，或在解压后的仓库根目录运行下方命令。
2. 在接收电脑上打开终端显示的本机接收页。手机扫页面上的二维码，笔记本打开页面显示的发送地址并输入六位配对码。不要在发送设备上打开 `127.0.0.1`，它指向设备自己。
3. 选择「照片和视频」或拖入文件。保持接收端运行，看到「已送达」后即可在接收电脑上打开收件箱。按 Control + C 停止接收。

```sh
cd LocalDrop
node server.mjs
```

默认收件箱是用户主目录下的 `~/LocalDrop/`。请把源码和收件箱放在不同目录。如果源码已经在这个位置，请先设置 `LOCALDROP_DIR` 指向仓库外的目录。带贴图的模型工程建议先压缩成 ZIP。

```text
~/LocalDrop/
├── 视频/2026-01-01/Coastline.mov
├── 3D模型/2026-01-01/Chair.glb
└── 图片/2026-01-01/Studio.heic
```

## 异地发送

| 使用场景 | 需要准备 | 文件经过哪里 |
| --- | --- | --- |
| 经常异地传输，电脑可能休眠 | [部署自己的私有收件箱](LocalDrop-Inbox/README.zh-CN.md)，在接收电脑上配置一次自动取件 | 私有站点暂存分块，电脑校验归档后清除分块 |
| 临时给在线电脑传文件 | 在接收端安装 cloudflared，运行 `node server.mjs --public-link` | 通过临时隧道转发，完整链接最长有效 24 小时 |

使用固定收件箱时，首次打开链接可能需要登录站点所属的 ChatGPT 账号。整批文件显示上传完成后就能关闭页面。「已上传，等待 Mac 取件」表示仍在云端排队，「已存到 Mac」表示已归档。仓库不提供共用的上传地址。

## 大文件与隐私

- 每块最多 4 MiB，使用 SHA-256 校验。短暂断网会自动重试。iOS 锁屏或切换应用可能暂停上传，请将页面保持在前台。网页被关闭后，重新选择同一份原文件即可核对进度并续传。
- 局域网直传使用 HTTP，只适合可信网络。不要将接收端口转发到公网。临时链接、二维码和配对码都能授权上传，请勿公开。
- 私有站点使用 HTTPS，云端可以读取暂存内容。未传完的分块会保留，归档后仍保留文件名、大小、时间和相对路径等传输记录。请勿公开站点或提交部署配置、日志、凭据、收件目录。

接收电脑也可以[导入本地文件或 HTTPS 直链](LocalDrop/README.zh-CN.md#从链接或本地文件收件)。想参与开发，请参阅[开发与测试](LocalDrop/README.zh-CN.md#开发与分享)。
