# 参与开发

感谢愿意花时间。这是一个人维护节奏的小项目，几条约定能让改动更容易被合进来。

## 环境

Node.js 22.13+ 和 pnpm 11。Windows 上还需要 Chrome 或 Chromium 跑浏览器测试（非标准位置时设置 `CHROME_PATH`）。

```sh
pnpm install --frozen-lockfile
pnpm build      # tsc --noEmit + vite build
pnpm test       # 单元测试与 SSH 会话集成测试
pnpm test:browser   # Playwright 端到端测试
pnpm package    # 生成便携版 OpsDck.exe（可选）
```

提交前至少跑通 `pnpm build` 和 `pnpm test`。改动涉及界面或终端交互时，再跑一次 `pnpm test:browser`。

## 代码约定

- 格式交给 prettier：`pnpm exec prettier --write .`（配置在 `.prettierrc.json`，单引号、无分号、110 列）。
- `server/` 是纯 ESM JavaScript，不进 `tsc` 检查，改动时更依赖测试来兜底。
- 前端是 React 19 + TypeScript，`strict` 且开了 `noUnusedLocals` / `noUnusedParameters`。
- 注释写"为什么"，不写"做了什么"。项目里的注释基本都在解释取舍，请沿用这个习惯。

## 安全相关的改动

这一块请格外保守，合入前会被重点看：

- 任何用户可控或远端可控的字符串**不得**拼进远端 shell 命令。需要拼时先过白名单正则，参考 `server/linux.mjs` 的 `checkId`。
- 远端输出只做分类，**不要**回传给浏览器（参考 `server/clusters.mjs` 的 `failure()`）。
- 新增的 HTTP 路由要经过 `localRequest()` 的来源校验；新增静态路径要经过 `readAsset()`。
- 不要引入新的 `unsafe-inline` / `unsafe-eval`，也不要放宽 CSP。
- 涉及凭据时，确认它不会被写进日志、错误信息、`localStorage` 或 `sessionStorage`。`test/browser.mjs` 的 `checkStorage()` 会断言这一点。

## 测试

修 bug 请带上能复现它的测试。可参考的写法：

- 纯函数与解析逻辑 → `test/linux.test.mjs`、`test/clusters.test.mjs`
- 协议与会话状态机 → `test/session.test.mjs`（内置一个真实 ssh2 服务端夹具，不需要系统 sshd）
- 界面与端到端 → `test/browser.mjs`

## 提交与 PR

- 一个 PR 做一件事。格式化改动和功能改动分开。
- 提交信息用中文或英文都可以，写清楚"改了什么、为什么"。
- PR 描述里说明验证方式（跑了哪些测试、手工验证了什么）。

## 新增依赖

请先说明必要性。运行时要保持轻量：目前只有 `ssh2`、`ws`、`xterm`、React 和图标字体。构建期的 `esbuild`、`postject`、`resedit` 只用于打包，不进运行时。
