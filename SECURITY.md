# 安全说明

## 报告漏洞

请**不要**用公开 issue 报告安全问题。用 GitHub 的 [私密漏洞报告](https://docs.github.com/zh/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) 提交，或在仓库页面的 Security 标签下选择 "Report a vulnerability"。

请尽量附上：复现步骤、影响版本、实际影响（能读什么、能执行什么）。收到后会在 7 天内确认，修复发布后再公开细节。

## 设计上的信任边界

OpsDck 的威胁模型是**单用户、本机、可信设备**。这一点不是免责声明，而是产品边界：

- 服务只监听 `127.0.0.1`，不做身份认证，靠每个进程随机生成的 token 和来源校验隔离浏览器与本地服务。
- 浏览器和本地服务之间是 **HTTP 明文**。同一台机器上的其他进程可以读到包括 SSH 登录凭据在内的流量。
- 不把密码和私钥写入磁盘或浏览器存储，但它们在连接期间会经过本地 Node 进程的内存。
- 远端主机按"可信"处理：监控和集群查询使用远端账号已有的权限和默认 CLI 配置，不自动提权。

因此：

- **不要**把监听端口反向代理、端口转发或暴露到公网。
- **不要**在多用户共享的机器上运行。
- 只有可信设备上才保存主机配置和指纹记录。

## 已知的加固项与非目标

| 项目                                            | 现状                                                                                |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| 跨站请求（DNS rebinding、CSRF、跨站 WebSocket） | 已防护，见 [docs/local-gateway-threat-model.md](docs/local-gateway-threat-model.md) |
| 静态资源路径穿越                                | 已防护（解码后校验 + `realpath` 兜底）                                              |
| 点击劫持、MIME 嗅探、Referer 泄漏               | 已防护（CSP、`X-Frame-Options`、`nosniff`、`no-referrer`）                          |
| 同机恶意进程                                    | **不在防护范围**（需要操作系统级隔离）                                              |
| 多用户机器                                      | **不在防护范围**（没有身份模型）                                                    |
| 传输加密                                        | **未实现**（本机回环）                                                              |
| 审计与留痕                                      | **未实现**，详见 README 的"使用边界"                                                |

## 支持范围

只对默认分支的最新代码提供安全修复。便携版请通过 `SHA256.txt` 校验完整性。
