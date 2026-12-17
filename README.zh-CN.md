<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

![LocalDrop 示意图，一段视频正在续传，一个 3D 模型已归档](docs/localdrop.svg)

# LocalDrop

**Agent 已经收到任务，8 GB 的原片却还在手机里。**

「把这段访谈剪成 30 秒的预告片。」你在手机上发出这句话，工作室 Mac 上的 Agent 几秒就能收到。可原片超过了会话附件上限，酒店 Wi-Fi 又总在上传途中断线，Mac 旁边也没人能点「接收」。

**LocalDrop 把原文件送到运行 Agent 的那台电脑。** 提前配置好[私有收件箱](LocalDrop-Inbox/README.zh-CN.md)，出门后用浏览器打开就能传。从 iPhone 相册选原片，或从笔记本拖入 3D 工程，断线后从上次确认的位置续传。即使 Mac 正在休眠，重新联网后也会自动取件。

看到「已存到 Mac」，点「复制给助手」，把路径粘贴回原来的会话。有权访问该目录的 Agent 就能打开指定的原片。整个过程，会话里只需发一行路径。

**[下载源码 ZIP](https://github.com/AlphaWill0/LocalDrop/archive/refs/heads/main.zip)** · [接收端手册](LocalDrop/README.zh-CN.md) · [私有收件箱部署](LocalDrop-Inbox/README.zh-CN.md) · [许可与署名](#许可与署名)

## 先用同一个 Wi-Fi 试一下

接收电脑需要 [Node.js](https://nodejs.org/) 20 或更高版本。局域网直传无需安装 npm 依赖，发送设备只需浏览器。

1. 从 GitHub 的 **Code → Download ZIP** 下载并解压。在 Mac 上双击 `LocalDrop/LocalDrop.command`，或在解压后的仓库根目录运行下方命令。
2. 在接收电脑上打开终端显示的本机接收页。手机扫页面上的二维码，笔记本打开页面显示的发送地址并输入六位配对码。不要在发送设备上打开 `127.0.0.1`，它指向设备自己。
3. 选择「照片和视频」或拖入文件。保持接收端运行，看到「已送达」后即可在接收电脑上打开收件箱。按 Control + C 停止接收。

```sh
cd LocalDrop
node server.mjs
```

## 文件存在哪里

默认收件箱是用户主目录下的 `~/LocalDrop/`。LocalDrop 按文件类型和本地日期归档，遇到重名文件会加序号，回执里也会带上这个序号，方便 Agent 区分不同版本。

请把源码和收件箱放在不同目录。如果源码已经在这个位置，请先设置 `LOCALDROP_DIR` 指向仓库外的目录。带贴图的模型工程建议先压缩成 ZIP。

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

## 许可与署名

**任何使用 LocalDrop 的场景都必须注明原仓库。** [LocalDrop 署名许可](LICENSE.zh-CN.md)适用于个人使用、团队内部部署和商业使用，也涵盖修改版、产品集成和托管服务。分发时须随附许可。如果他人会使用你的部署或集成，请在界面或使用文档中提供容易找到的署名。

可将下列署名复制到项目 README、「关于」页面或第三方声明中。

> LocalDrop by AlphaWill0 - <https://github.com/AlphaWill0/LocalDrop>

仅供个人使用时，随工具保留所附许可即可。你传输的文件以及用这些文件创作的作品无需署名。
