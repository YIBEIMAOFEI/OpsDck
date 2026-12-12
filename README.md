# OpsDck

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.13-339933.svg)](https://nodejs.org)

以 SSH 终端为中心的本机运维工作台。一个主机标签对应一条 SSH 连接。终端分屏、系统采集、Docker 操作和 SFTP 各用独立的 SSH 通道。远端无需安装 OpsDck Agent。

![OpsDck 演示工作台](docs/workspace.png)

> English readers: see [README.en.md](README.en.md).

## 运行

Windows 上双击 [OpsDck.cmd](OpsDck.cmd)。首次启动缺少依赖或构建产物时会自动安装项目依赖并构建。浏览器打开 [本机工作台](http://127.0.0.1:4317/)，保持启动窗口开启。若已有实例，启动器会打开已有页面。端口冲突时可以运行 `OpsDck.cmd -Port 4318`。

使用 Node.js 22.13+ 和 pnpm 11 直接启动也可以。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

在项目目录执行上述命令。服务仅读取本地 `dist`，默认监听 `127.0.0.1:4317`。可通过环境变量 `PORT` 修改端口。修改前端源码后重新构建并刷新页面，修改后端后需要重启。Windows 启动器优先使用系统 PATH，若找不到工具，会在当前进程临时尝试已安装的 Codex 运行时。

## 第一次使用

1. 初次打开显示演示环境。可输入 `help` 查看模拟命令，在演示容器上试用停止和启动。演示数据只存在于浏览器内存中。
2. 点「新建连接」，填写地址、端口和用户名，选择密码或私钥。首次保存真实主机后会隐藏演示主机，可在设置里重新开启。
3. 首次登录时通过独立可信渠道核对主机的 SHA-256 指纹。遇到指纹变化时应用会阻止连接。确认服务器密钥确实已轮换后，在主机编辑框的「已信任的主机指纹」中清除旧记录再重连。
4. 点击 CPU 或内存数值，查看对应进程排行。点击进程名，若 Linux cgroup 中能识别容器 ID 且 Docker 列表有对应容器，即可查看日志、打开容器 Shell 或管理容器。
5. 通过顶部按钮切换侧栏和底部面板。拖动底部面板上沿可以调整高度。Ctrl K 打开快速访问，选中常用命令只会填入终端，需要按回车执行。

## 便携版 EXE

把工作台打包成一个 `OpsDck.exe`，拷到其他 Windows 电脑双击即可运行，目标机器不需要 Node.js、pnpm 或管理员权限。

```sh
pnpm package
```

产物在 `dist-portable/`：`OpsDck.exe`、`使用说明.txt`、`SHA256.txt`，以及压缩包 `OpsDck-<版本>-win-x64.zip`。

打包过程：构建前端 → esbuild 把服务端及其依赖打成单文件 → `dist/` 作为 SEA 资产写入 → 注入官方 Node.js 24 运行时的副本 → 写入图标与版本信息。运行时不再从磁盘读取 `dist/`，也不会解压临时文件，因此可以放在只读目录或 U 盘里直接运行。

首次打包会下载官方 Node.js 运行时到 `.cache/node/`（约 37 MB，之后复用）。可用 `OPSDCK_NODE_EXE` 指定已有的 `node.exe`，或用 `OPSDCK_NODE_VERSION` 换运行时版本。图标由 `pnpm icon` 从 `public/mark.svg` 生成，缺失时打包会跳过图标。

便携版启动后默认打开浏览器，端口被占用时自动改用空闲端口。参数见 `OpsDck.exe --help`。

`OpsDck.exe` 未经代码签名，从网络下载到其他电脑后首次运行可能显示「Windows 已保护你的电脑」，需要点「更多信息 → 仍要运行」。用 `OPSDCK_EXE` 可以针对便携版跑完整的 SSH 端到端测试（临时目录 + 精简环境变量）：

```powershell
$env:OPSDCK_EXE='dist-portable\OpsDck.exe'; pnpm test:browser
```

## 远程环境

| 功能             | 依赖与范围                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH 终端         | 支持密码或私钥登录、多个主机标签、每个标签双分屏。浏览器刷新或关闭会断开连接。                                                                                        |
| Linux 监控       | 需要可执行 POSIX Shell、awk、df、sleep 并读取 /proc。默认每 3 秒取样，可切换为 5 秒或 10 秒及暂停。最近 48 个点保存在当前会话内。                                     |
| 进程             | 合并 CPU 和驻留内存占用各前 50 项。进程 CPU 按单个逻辑核 100% 计算，主机 CPU 按整机 100% 计算。                                                                       |
| 磁盘和网络       | 磁盘为根分区，网络为非回环接口汇总，排除常见 veth、docker 和 br- 接口。内存和容量使用 1024 进制换算。                                                                 |
| Docker           | 远端需提供 Docker CLI，当前 SSH 用户需要相应权限。初次连接读取列表和统计，容器面板可见时定时刷新。支持确认后启停和重启、最近 200 行日志、用 sh 进入运行中的容器。     |
| SFTP             | 远端需提供 SFTP 子系统。只读浏览目录，预览不超过 128 KiB 的 UTF-8 文本，每个目录最多 5000 项。                                                                        |
| Kubernetes / K3s | 在集群面板点选后调用远端 kubectl 或 k3s kubectl，使用远程用户当前上下文。需要读取节点及所有命名空间的 Deployment、StatefulSet、DaemonSet 权限。暂不支持外部插件认证。 |
| Docker Swarm     | 需要在有权限的管理节点上运行 Docker CLI，手动查询节点、服务和副本状态。                                                                                               |

## 使用边界

- 适合可信的单用户本机。服务使用 HTTP 和 WebSocket 在本机回环通信，通过 SSH 连接远端。请勿把本机监听端口直接转发至外网。没有团队身份认证或多租户隔离。
- 浏览器本地存储保存主机名称、地址、用户名、端口、分组、主机指纹和界面偏好。应用不会把密码、私钥、私钥口令保存到磁盘或浏览器存储。登录材料在当前连接过程中会经过本地 Node 服务。请仅在可信设备与浏览器中使用。
- 监控和集群查询使用远端账号的已有权限与默认 CLI 配置。不会自动安装软件、执行 sudo、创建集群或改变调度。终端与 Docker 启停操作会真实影响已连接的主机。
- 首版提供本地 Web 客户端。窄屏布局不提供跨设备访问。尚未实现跨机器部署、调度、自愈、持久化监控、原生移动端、跳板机和后台会话恢复。

## 验证

```sh
pnpm test
pnpm build
pnpm test:browser
pnpm package
```

浏览器测试需要 Chrome 或 Chromium，非标准安装位置可设置 `CHROME_PATH`。测试动态生成 SSH 密钥和临时账号，在回环地址完成真实 SSH 握手及 PTY 收发。测试服务模拟 Linux 指标、Docker、集群命令和 SFTP 内容，不执行真实运维操作。在 Linux 上运行单测会额外读取本机 procfs 验证采集脚本。

## 代码入口

- [src/main.tsx](src/main.tsx) 管理工作台布局、会话和快捷键
- [src/session.ts](src/session.ts) 管理终端、WebSocket 和会话数据
- [server/index.mjs](server/index.mjs) 提供本地静态资源及 WebSocket 握手
- [server/assets.mjs](server/assets.mjs) 读取构建产物，兼容磁盘与内嵌两种来源
- [server/session.mjs](server/session.mjs) 建立 SSH 会话并路由请求
- [server/linux.mjs](server/linux.mjs) 采集 Linux 指标和执行 Docker 操作
- [server/clusters.mjs](server/clusters.mjs) 查询已有集群
- [server/remote.mjs](server/remote.mjs) 封装 SSH exec 与只读 SFTP
- [tools/package.mjs](tools/package.mjs) 生成便携版 `OpsDck.exe`
- [tools/icon.mjs](tools/icon.mjs) 从 `public/mark.svg` 生成应用图标

## 安全

本机服务只监听回环地址，但浏览器里的任何一个网页都能向它发起请求，所以来源校验、令牌分发和路径校验都由服务自己负责。完整的信任边界与残余风险见 [SECURITY.md](SECURITY.md)，实现原理见 [本机网关威胁模型](docs/local-gateway-threat-model.md)。

发现漏洞请走 [私密漏洞报告](https://github.com/YIBEIMAOFEI/OpsDck/security/advisories/new)，不要开公开 issue。

## 参与

欢迎 issue 和 PR。动手前先看 [CONTRIBUTING.md](CONTRIBUTING.md)，里面有环境、代码约定和安全相关改动的红线。

## 延伸阅读

- [你的 localhost 不是私有的：本机 Web 网关的威胁模型](docs/local-gateway-threat-model.md) —— DNS rebinding、跨站 WebSocket、令牌分发、路径穿越、点击劫持等 12 个攻击面，每一项都给"错误做法 / 正确做法 / 怎么自测"，附五分钟自测脚本。

## 许可证

[MIT](LICENSE)
