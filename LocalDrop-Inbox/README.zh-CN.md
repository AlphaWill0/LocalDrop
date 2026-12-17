# 配置自己的远程收件箱

[English](README.md) · **简体中文** · [返回 LocalDrop](../README.zh-CN.md) · [使用须署名](../LICENSE.zh-CN.md)

LocalDrop by AlphaWill0 - <https://github.com/AlphaWill0/LocalDrop>

这是一套可选的 ChatGPT Sites 网页模板。只在同一网络内传文件时，直接使用[接收端](../LocalDrop/README.zh-CN.md)即可。异地收件需要支持 Vinext、Cloudflare Workers、D1、R2 和服务访问的 Sites 账号，以及一台运行 Node.js 20 或更新版本的接收电脑。

**每个人都应创建自己的私有站点。** 网站依赖 Sites 在请求到达应用前完成访问控制。所有获准访问的人共用同一份文件队列和回执。请勿设为公开访问，也不要直接用静态托管或公开的 Worker 运行这套 API。

## 创建站点

1. 用自己的账号新建一个仅本人可访问的 Sites 项目，选择 Vinext 和 Cloudflare Workers。这个目录只包含应用源码和迁移文件，依赖、构建脚本和部署标识由新项目提供。
2. 把本目录的 `app/`、`lib/`、`db/`、`drizzle/`、`public/` 和 `cloudflare-env.d.ts` 按原路径合并到新项目。保留框架配置，确认项目包含 `lucide-react`、`drizzle-orm` 和指向项目根目录的 `@/` 别名。
3. 在新项目的托管配置中将 D1 绑定命名为 `DB`，R2 绑定命名为 `BUCKET`。在空数据库中按编号依次应用 [0000](drizzle/0000_closed_sister_grimm.sql) 和 [0001](drizzle/0001_powerful_lady_mastermind.sql)。如果部署流程已应用迁移，不要重复执行。
4. 发布为私有站点。用未登录的浏览器确认访问需要登录，再用站点所属账号打开。请勿把自己的部署配置同步到本仓库。

## 连接接收电脑

在仓库的 `LocalDrop/` 目录操作。设置 `LOCALDROP_SITE` 为新站点的 HTTPS 源地址，不带路径或末尾斜杠。可用 `LOCALDROP_DIR` 另选收件目录，默认是 `~/LocalDrop/`。若仓库正好克隆到了这个位置，请先将收件目录改到仓库之外。

请让有权访问该站点的助手或凭据管理器把站点服务凭据通过标准输入传入下方命令，传完即关闭输入流。不要把凭据写入命令参数、源码、聊天或日志。每个收件箱只运行一个取件程序。

| 场景 | 命令 |
| --- | --- |
| macOS 登录后自动取件 | `node service.mjs install` |
| 临时运行或其他系统 | `node pickup.mjs`，保持进程运行 |
| 停用 macOS 服务并删除钥匙串凭据，保留文件 | `node service.mjs uninstall` |

macOS 后台服务使用当前用户的登录钥匙串。如果安装时钥匙串锁定，程序先在内存中保留凭据，解锁后再尝试保存。保存前如果进程退出、注销或重启，需要重新配置。

## 确认文件已到达

用一份无敏感内容的小文件试传。看到「已上传，等待 Mac 取件」表示云端已收齐。看到「已存到 Mac」后，在接收电脑的 `LocalDrop/` 源码目录运行 `node server.mjs --latest`，核对文件路径和内容。

上传使用 HTTPS，文件分块会暂存在私有云端，归档确认后自动清理。传输记录仍保留文件名、大小、时间和相对路径等信息。未完成的上传也会占用云端空间。
