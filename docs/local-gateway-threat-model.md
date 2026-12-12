# 你的 localhost 不是私有的：本机 Web 网关的威胁模型

> 目标读者：在做「本地服务 + 浏览器界面」这类工具的人 —— Electron 应用、本地 CLI 的 Web UI、Jupyter 式的笔记本服务、NAS 管理面板、桌面端配套进程。
> 结论先行：**监听 `127.0.0.1` 只能阻止别的机器连进来，挡不住你正在浏览的任何一个网页。** 同源策略保护的是"网页之间"，不保护"网页与你的本机服务之间"。这道墙必须由你自己砌。

---

## 0. 一个反直觉的事实

假设你写了一个本地服务，监听 `127.0.0.1:4317`，没有登录，因为"反正只有本机能访问"。

现在你打开任意一个网页 `https://evil.example`。这个页面里的 JavaScript 可以：

```js
// 不需要任何权限，也不会弹窗
fetch('http://127.0.0.1:4317/api/session')
```

浏览器会真的发出这个请求。页面读不到响应（因为对方没给 CORS 头），但**请求已经到达你的服务并被处理了**。如果你的接口是"执行某个动作"，那么动作已经执行完了 —— 读不到响应不代表没生效。

这就是本机服务的基本处境：**它的可达性由浏览器的网络栈决定，而不是由你的防火墙决定。**

更糟的是 DNS rebinding：攻击者把 `evil.example` 的 TTL 设成 0，先解析到自己的服务器（让页面加载成功），随后把记录改成 `127.0.0.1`。此后页面里的 `fetch('/api/session')` 打到的就是**你的本机服务**，而且因为 URL 还是 `http://evil.example/...`，在浏览器眼里这是**同源请求** —— 页面能读到响应。

到这一步，攻击者拿到的不是一个 403，而是一个完整的 API。

---

## 1. 攻击面全景

| #   | 攻击面         | 一句话描述                           | 常见错误                         |
| --- | -------------- | ------------------------------------ | -------------------------------- |
| 1   | 端口发现       | 任意网页可探测本机端口是否开放       | 用固定端口 + 可识别响应          |
| 2   | CSRF           | 浏览器自动附带环境凭据               | 用 cookie 做会话，且不校验来源   |
| 3   | DNS rebinding  | 同源请求打到本机服务                 | 只校验 Origin，不校验 Host       |
| 4   | 跨站 WebSocket | WS 不受同源策略约束                  | 握手时不校验 Origin              |
| 5   | 令牌分发       | 令牌可被第三方页面取得               | 把 token 放在 URL 或 cookie 里   |
| 6   | 路径穿越       | 静态服务被 `..` 打出目录             | 只做字符串替换，不做真实路径校验 |
| 7   | 点击劫持       | 被 iframe 套住诱导点击               | 没有 `frame-ancestors`           |
| 8   | MIME 嗅探      | JSON 被当成脚本执行                  | 没有 `nosniff`                   |
| 9   | XSS / 注入     | 渲染了不可信的远端数据               | "本机没有用户输入，不用管"       |
| 10  | 凭据泄漏       | 密码进了日志、错误信息、localStorage | 顺手 `console.log`               |
| 11  | 错误回显       | 远端报错原样回传浏览器               | 直接透传 stderr                  |
| 12  | 背压           | 慢消费者拖垮或断开连接               | 缓冲满了直接 `terminate()`       |

下面逐条拆。每条都给"攻击怎么打 → 错误做法 → 正确做法"。

---

## 2. 逐项拆解

### 2.1 端口发现：你无法隐藏，但可以让它没用

固定端口（比如 4317）很容易被全网段扫描。任何页面都能这样探测：

```js
const img = new Image()
img.onload = () => console.log('存在')
img.onerror = () => console.log('不存在')
img.src = 'http://127.0.0.1:4317/favicon.ico'
```

**这挡不住**，也不值得挡。正确的思路是：**被发现无所谓，被使用才要紧**。所以重点不是隐藏，而是让"发现了也调不动"—— 也就是后面 2.3、2.4、2.5 的内容。

顺带一提：随机端口只能提高成本，不能当作防线。真正的防线是来源校验。

### 2.2 不要用 cookie 承载身份

CSRF 的本质是**环境凭据**：浏览器会自动带上 cookie，页面不需要知道它。

本地工具最省事的做法是"第一次访问时种一个 session cookie"，这恰好踩中了 CSRF 的靶心。因为 cookie **不区分请求是谁发起的**。

正确的思路是**去掉环境凭据**：不用 cookie，改为每个进程启动时随机生成一个令牌，通过一个页面能读、第三方页面读不到的通道下发。

没有 cookie，就没有自动附带；没有自动附带，CSRF 就无处下手。这是"设计上消除"而不是"打补丁防住"。

### 2.3 校验 Host，而不是只校验 Origin

这是 DNS rebinding 的要害，也是最多人做错的一条。

关键事实：**同源 GET 请求不带 `Origin` 头。**

所以 2.0 那个 rebinding 场景里，攻击页面发出的请求长这样：

```
GET /api/session HTTP/1.1
Host: evil.example          ← 有
Origin: （没有）             ← 没有
```

如果你只写"有 Origin 就校验、没有就放行"，这一枪正好打空。

`Host` 是**永远存在**的，而且是浏览器按 URL 填的。所以校验 Host 才是对的：

```js
// server/index.mjs
function localRequest(req, requireOrigin = false) {
  const { host, origin } = req.headers
  const address = server.address()
  if (!address) return false
  const suffix = address.port === 80 ? '' : ':' + address.port
  // ① Host 必须是本机回环地址 —— 挡住 DNS rebinding
  if (host !== '127.0.0.1' + suffix && host !== 'localhost' + suffix) return false
  // ② 有 Origin 就必须精确等于自己的源
  if ((requireOrigin || origin !== undefined) && origin !== 'http://' + host) return false
  // ③ 现代浏览器的额外信号
  const site = req.headers['sec-fetch-site']
  return !site || site === 'same-origin' || site === 'none'
}
```

三条的分工：

- **Host 校验**是主防线。rebinding 打过来的请求 Host 是 `evil.example`，直接 403。
- **Origin 校验**覆盖跨站请求（有 Origin 的情况），要求精确等于 `http://` + Host，不做前缀匹配、不做子串匹配。
- **`Sec-Fetch-Site`** 是纵深防御。老浏览器不发这个头，所以不能默认拒绝，只能"有就必须对"。

这三条同时成立，才谈得上"本机服务只有本页面能用"。

### 2.4 WebSocket 没有同源策略

这是另一个高频事故点。很多人以为"WS 开着 Origin 检查就行了"，但更常见的是**根本没写**。

WebSocket 握手是一个 `GET` + `Upgrade`。**服务端不会替你做同源检查** —— 浏览器确实会带上 `Origin`，但要不要拒绝是你的代码决定。一个跨站页面可以这样打：

```js
new WebSocket('ws://127.0.0.1:4317/ws') // 浏览器会带上 origin: https://evil.example
```

如果你的握手不校验 Origin，这条连接就建立了，双向任意收发。

那令牌怎么传？WS 握手不允许页面设置自定义请求头，但允许设置**子协议**：

```js
new WebSocket(url, ['opsdck', token])
```

子协议名会被写进 `Sec-WebSocket-Protocol`，服务端可读、第三方页面拿不到（因为它读不到 `/api/session` 的响应）。这比把 token 拼在 URL 里干净得多 —— URL 会进日志、进 `Referer`、进浏览器历史。

```js
// server/index.mjs
server.on('upgrade', (req, socket, head) => {
  const protocols = req.headers['sec-websocket-protocol']?.split(',').map((p) => p.trim()) || []
  const candidate = Buffer.from(protocols[1] || '')
  if (
    !localRequest(req, true) || // Origin 必须存在且匹配
    req.url !== '/ws' ||
    protocols.length !== 2 || // 不许夹带其他子协议
    protocols[0] !== 'opsdck' ||
    candidate.length !== token.length || // 先比长度，避免长度泄漏
    !timingSafeEqual(candidate, Buffer.from(token))
  ) {
    return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  }
  sockets.handleUpgrade(req, socket, head, createSession)
})
```

两个容易忽略的细节：

1. **`timingSafeEqual` 之前要先比长度**，否则长度不匹配时它直接抛异常，等于给了攻击者一个长度预言机。
2. **令牌用 `base64url` 而不是标准 base64**。因为 `new WebSocket(url, [token])` 里的子协议必须符合 HTTP token 语法，`+`、`/`、`=` 会让浏览器抛 `SyntaxError`。这个坑我在实现时踩了一次 —— 现象是"浏览器里永远连不上，但服务端看不到任何请求"，因为异常发生在构造对象那一刻。

### 2.5 令牌只能走一条通道

令牌的传递方式决定它会不会泄漏：

| 方式                          | 问题                                    |
| ----------------------------- | --------------------------------------- |
| URL 查询参数                  | 进浏览器历史、`Referer`、代理日志、截图 |
| Cookie                        | 自动附带 → CSRF（见 2.2）               |
| `localStorage`                | 任何 XSS 都能读                         |
| **`Sec-WebSocket-Protocol`**  | 页面可设、跨站读不到 ✅                 |
| **`fetch` 响应体 + 内存持有** | 响应无 CORS 头，跨站读不到 ✅           |

后两种是这个项目采用的方式：`GET /api/session` 用同源 `fetch` 拿 token，只存在内存里，刷新即失效；WS 握手用它做子协议。

再补一条容易被忽略的：`/api/session` 必须带 `Content-Type: application/json` 和 `X-Content-Type-Options: nosniff`。否则老式浏览器在 `<script src="http://127.0.0.1:4317/api/session">` 场景下可能把 JSON 当脚本执行 —— 这叫 JSON hijacking，虽然现代浏览器基本免疫，但成本只是两个响应头。

### 2.6 路径穿越：字符串替换一定不够

静态文件服务的经典错误：

```js
// 错的
const file = path.join(root, req.url.replace('../', ''))
```

`../` 换成空之后，`....//` 会被拼回 `../`。这类绕过有无穷多种（编码、大小写、反斜杠、空字节）。

Windows 上还要多防四件事：

- `\` 也是分隔符（`..\..\`）
- `C:` 和 `:` 可以引出盘符或 NTFS 数据流（`file.txt::$DATA`）
- `//` 是协议相对 URL，会被浏览器当作外部主机
- junction / symlink 可以让"看起来在目录内"的路径指到目录外

本项目的做法是**先规范化，再验证真实路径**：

```js
// 第一步：字符串层拒绝明显非法的请求
const path = decodeURIComponent(req.url.split('?')[0])
if (
  !path.startsWith('/') ||
  path.startsWith('//') ||
  /[\\:\x00]/.test(path) ||
  path.split('/').some((part) => part.startsWith('.'))
)
  return res.writeHead(404).end()

// 第二步：真实路径必须落在 dist/ 之内
const base = await realpath(distRoot())
const file = await realpath(join(base, name))
const rel = relative(base, file)
if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return null
```

`decodeURIComponent` **必须在检查之前**执行 —— 否则 `%2e%2e%2f` 会被当成合法文件名。用 `realpath` 而不是 `resolve` 是关键：只有 `realpath` 会解开 junction 和符号链接。

### 2.7 点击劫持与嵌入

本机工具有"危险按钮"（停止容器、关闭会话）。如果能被套进 iframe，攻击者可以把它盖在"领取奖品"按钮上诱导点击。

```http
Content-Security-Policy: frame-ancestors 'none'
X-Frame-Options: DENY
```

两个都要写，CSP 是现代的，`X-Frame-Options` 兼容老的。

### 2.8 "本机没有用户输入，所以不用管 XSS" —— 错

这个项目的界面里，有一批数据来自**远端主机**：进程名、容器名、K8s 对象名、主机名、文件路径。

远端是可信的吗？不一定。一个多租户 K8s 集群里，其他命名空间的对象名由别人控制；一个被入侵的容器可以把进程名设成任意字符串。**远端数据就是不可信数据。**

所以即便"本机只有你一个人用"，CSP 依然要写全：

```http
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
font-src 'self' data:;
img-src 'self' data: blob:;
connect-src 'self' ws://127.0.0.1:4317;
object-src 'none';
base-uri 'none';
form-action 'none';
frame-ancestors 'none'
```

其中 `style-src 'unsafe-inline'` 是个无奈的选择 —— React 的内联 `style={{...}}` 需要它。如果不用内联样式，可以去掉。

**额外的一层**：控制字符。远端字符串里可以藏 ANSI 转义、`\u202e`（RTL override，能让文件名显示顺序反转，伪装成 `exe.pdf`）、零宽字符。这些东西绕过 HTML 转义，但会在界面上骗人。所以解析层要主动过滤：

```js
// server/clusters.mjs
if (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) invalid()
```

这一行防的是"看起来是 A 其实是 B"，不是 XSS。很多人只记得防 XSS，忘了防视觉欺骗。

### 2.9 凭据：不进磁盘、不进日志、不进错误信息

本地工具要连远端，就会经手密码和私钥。三条硬规则：

1. **不落盘**。不写配置文件、不写 `localStorage`、不写日志。这个项目的测试里有一条断言，直接检查 `localStorage` 和 `sessionStorage` 里没有密码、口令和 `PRIVATE KEY` 字样。
2. **用完即弃**。连接建立后立刻从库对象上抹掉：

```js
client.once('ready', () => {
  client.config.password = client.config.privateKey = undefined
  // ...
})
```

3. **错误信息不回显**。认证失败只给固定文案，绝不把"你输入的是 xxx"拼回去。

**但要说清楚残余风险**：这个架构下，凭据在连接期间会经过本地 Node 进程的内存，而且浏览器与本地服务之间是**明文 HTTP**。同机上的其他进程（理论上包括同用户的恶意程序）可以读到。这是"本机单用户"模型的固有代价，写进文档比假装不存在强。

### 2.10 远端错误：分类，不要透传

一个和"Web 安全"无关、但属于威胁模型的点。

从远端拿到的 `stderr` 可能包含：集群 server URL、认证 token、内网主机名、路径、甚至别的应用的凭据。把它原样回传到浏览器（哪怕是转义过的），等于把远端的信息面暴露给了前端和任何打开 DevTools 的人。

正确做法是**在服务端分类，只回传固定文案**：

```js
// server/clusters.mjs
function failure(engine, error) {
  const message = String(error?.stderr || error?.message || '')
  if (error?.code === 127 || /command not found/i.test(message)) return '远程主机未找到 kubectl 或 k3s'
  if (error?.code === 78) return '当前 Kubernetes 上下文依赖外部认证插件，已停止查询'
  if (/forbidden|unauthorized|permission denied/i.test(message)) return '请检查当前上下文的认证和权限'
  // 注意：这里返回的每一句都是常量
  return '无法查询 Kubernetes，请检查当前上下文和 API 服务'
}
```

代价是排错变难。取舍：**细节可以给，但要显式地、逐条地给**，不要"整段透传"这种默认行为。

---

## 3. 可以抄的检查清单

| 威胁           | 一行防御                                                 | 怎么验证                                        |
| -------------- | -------------------------------------------------------- | ----------------------------------------------- |
| DNS rebinding  | 校验 `Host` 等于 `127.0.0.1:port` 或 `localhost:port`    | `curl -H 'Host: evil.example'` 应 403           |
| CSRF           | 不用 cookie，用进程内随机 token                          | 检查任意响应都不带 `Set-Cookie`                 |
| 跨站请求       | `Origin` 存在时必须精确匹配                              | `curl -H 'Origin: https://evil.example'` 应 403 |
| 跨站 WebSocket | 握手校验 `Origin` + 子协议 token + `timingSafeEqual`     | 无 token / 错 token / 无 Origin 都应 403        |
| 令牌泄漏       | 只走响应体与 `Sec-WebSocket-Protocol`                    | 搜代码里 token 有没有进 URL 或存储              |
| 路径穿越       | 解码后拒绝 `.` 开头段、`\`、`:`、NUL，再 `realpath` 兜底 | `curl --path-as-is` 打 13 种向量                |
| 点击劫持       | `frame-ancestors 'none'` + `X-Frame-Options: DENY`       | 用 iframe 加载应被拒                            |
| MIME 嗅探      | `X-Content-Type-Options: nosniff`                        | 检查响应头                                      |
| XSS            | CSP 不给 `unsafe-inline`/`unsafe-eval`，并过滤控制字符   | 检查 CSP 头                                     |
| 凭据           | ready 后抹掉、错误不回声、存储里没有                     | 断言 `localStorage` 内容                        |
| 错误回显       | 服务端分类，只发常量文案                                 | 搜有没有透传 stderr                             |
| 背压           | 暂停读取，不要断连                                       | 让前端慢消费，看连接是否被杀                    |

### 五分钟自测脚本

```bash
BASE=http://127.0.0.1:4317

# 1. DNS rebinding 的形状
curl -s -o /dev/null -w 'Host 伪造 -> %{http_code}\n' -H 'Host: evil.example' $BASE/

# 2. 跨站 Origin
curl -s -o /dev/null -w '跨站 Origin -> %{http_code}\n' -H 'Origin: https://evil.example' $BASE/

# 3. 路径穿越（必须用 --path-as-is，否则 curl 自己会规范化掉）
for p in '/../package.json' '/%2e%2e/package.json' '/..%2fpackage.json' \
         '/%2e%2e%5cpackage.json' '/./../package.json' '//etc/passwd'; do
  printf '%-28s %s\n' "$p" "$(curl -s --path-as-is -o /dev/null -w '%{http_code}' "$BASE$p")"
done

# 4. 无 token 的 WS 握手
curl -s -o /dev/null -w 'WS 无 token -> %{http_code}\n' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H "Sec-WebSocket-Key: $(head -c16 /dev/urandom | base64)" \
  -H 'Origin: http://127.0.0.1:4317' \
  --max-time 3 "$BASE/ws"
```

期望：前三组是 403/404，WS 是 403。任何一条返回 200，就说明有洞。

---

## 4. 这套模型的边界（诚实版）

写清"防什么"和"不防什么"同样重要。这个项目明确不防：

1. **同机上的其他进程。** 明文 HTTP，没有进程级隔离。它假设这台机器是你的。
2. **浏览器扩展。** 有 host 权限的扩展能读 `localStorage`、能改请求。这是浏览器的信任决定，不是应用的。
3. **多用户机器。** 没有身份模型，第二个登录用户能连上同一个端口。
4. **端口被发现。** 无法阻止，只能阻止被使用。
5. **用户自己把端口转发出去。** `ssh -L`、ngrok、反向代理 —— 一旦暴露到非回环地址，`Host` 校验会失败，服务会全部 403（这是**故意的**）。

还有一个架构层面的思考：**为什么不用 Unix socket 或 Windows 命名管道？** 那样可以完全绕开浏览器的威胁模型。答案是 —— 浏览器连不上命名管道。既然 UI 是浏览器里的一个标签页，你就被迫暴露一个 TCP 端口，于是就必须自己把同源的工作补上。这是"选择用浏览器做界面"的必然代价。

最后，这套东西**正在被浏览器自身加强**：Chrome 的 Private Network Access / Local Network Access 已经在限制公网页面访问私网地址，将来可能会默认要权限。但这是"将来的兜底"，不是"现在的防线"—— 你现在就得自己防。

---

## 5. 结语

本机 Web 服务的威胁模型有个奇怪的引力：**越方便，越容易漏**。因为它们天然长得很像"内部工具"，而内部工具的习惯是不设防。

把这套东西做对，成本其实不高 —— 大概二十行代码加五条响应头。难的不是实现，是**意识到需要做**。

如果你手上有一个"监听 localhost 就当私有"的工具，花五分钟跑一下上面那段自测脚本。我赌有一部分是直接放行的。

---

_本文的实现细节来自开源项目 [OpsDck](https://github.com/YIBEIMAOFEI/OpsDck) —— 一个以 SSH 终端为中心的本机运维工作台。文中所有防御都在该仓库里，配有对应的测试用例。_
