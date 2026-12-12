import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { extname } from 'node:path'
import { WebSocketServer } from 'ws'
import { portable, readAsset } from './assets.mjs'
import { createSession } from './session.mjs'

const version = typeof __OPSDCK_VERSION__ === 'undefined' ? '未发布' : __OPSDCK_VERSION__

const help = `OpsDck ${version} — 以 SSH 终端为中心的本机运维工作台

用法
  OpsDck.exe [选项]

选项
  --port=<端口>  监听端口，默认 4317；0 表示随机取一个空闲端口
  --no-browser   启动后不自动打开浏览器
  --browser      启动后自动打开浏览器（便携版默认打开）
  -h, --help     显示本帮助
  -v, --version  显示版本

启动后浏览器访问 http://127.0.0.1:<端口>/ ，关闭本窗口即停止服务。
服务只监听本机回环地址，请不要把端口转发到外网。`

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
}

function options(args) {
  const result = { port: Number(process.env.PORT ?? 4317), browser: undefined }
  for (const arg of args) {
    if (arg === '-h' || arg === '--help') result.help = true
    else if (arg === '-v' || arg === '--version') result.version = true
    else if (arg === '--no-browser') result.browser = false
    else if (arg === '--browser') result.browser = true
    else if (arg.startsWith('--port=') && /^\d{1,5}$/.test(arg.slice(7))) result.port = Number(arg.slice(7))
    else throw new Error(`无法识别的参数 ${arg}，可用 --help 查看用法`)
  }
  return result
}

function openBrowser(url) {
  // Best effort. The URL is always printed, so a failure here is not fatal.
  if (process.platform === 'win32') {
    // Verbatim arguments keep cmd from reading the URL as `start`'s window title.
    try {
      spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      }).unref()
    } catch {
      /* The printed URL is the fallback. */
    }
    return
  }
  try {
    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {
      detached: true,
      stdio: 'ignore',
    }).unref()
  } catch {
    /* The printed URL is the fallback. */
  }
}

function start(settings) {
  const port = settings.port
  const token = randomBytes(32).toString('base64url')

  // Loopback binding alone does not prevent a web page from contacting this server.
  function localRequest(req, requireOrigin = false) {
    const { host, origin } = req.headers
    const address = server.address()
    if (!address) return false
    const suffix = address.port === 80 ? '' : ':' + address.port
    if (host !== '127.0.0.1' + suffix && host !== 'localhost' + suffix) return false
    if ((requireOrigin || origin !== undefined) && origin !== 'http://' + host) return false
    const site = req.headers['sec-fetch-site']
    return !site || site === 'same-origin' || site === 'none'
  }

  async function serve(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (!localRequest(req)) return res.writeHead(403).end()
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        "img-src 'self' data: blob:",
        "connect-src 'self' ws://" + req.headers.host,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    )
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end()
    if (req.url === '/api/session') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ token }))
    }

    const path = decodeURIComponent(req.url.split('?')[0])
    if (
      !path.startsWith('/') ||
      path.startsWith('//') ||
      /[\\:\x00]/.test(path) ||
      path.split('/').some((part) => part.startsWith('.'))
    ) {
      return res.writeHead(404).end()
    }
    const body = await readAsset(path)
    if (!body) return res.writeHead(404).end()
    const type =
      types[extname(path === '/' ? 'index.html' : path).toLowerCase()] || 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length })
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  const server = createServer((req, res) => {
    serve(req, res).catch(() => res.writeHead(404).end())
  })
  const sockets = new WebSocketServer({
    noServer: true,
    // Large enough for a pasted file, small enough to stay a memory bound. The
    // client slices input at 32 KiB, so this only backstops other clients.
    maxPayload: 4 * 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: () => 'opsdck',
  })
  server.on('upgrade', (req, socket, head) => {
    const protocols = req.headers['sec-websocket-protocol']?.split(',').map((p) => p.trim()) || []
    const candidate = Buffer.from(protocols[1] || '')
    if (
      !localRequest(req, true) ||
      req.url !== '/ws' ||
      protocols.length !== 2 ||
      protocols[0] !== 'opsdck' ||
      candidate.length !== token.length ||
      !timingSafeEqual(candidate, Buffer.from(token))
    ) {
      socket.once('error', () => socket.destroy())
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    sockets.handleUpgrade(req, socket, head, createSession)
  })

  // Detect half-open browser connections so their remote PTYs do not linger.
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (ws.awaitingPong) ws.terminate()
      else {
        ws.awaitingPong = true
        ws.once('pong', () => {
          ws.awaitingPong = false
        })
        ws.ping()
      }
    }
  }, 30_000)
  heartbeat.unref()

  function shutdown() {
    clearInterval(heartbeat)
    for (const ws of sockets.clients) ws.terminate()
    server.close()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  let fallback = false
  const listening = () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    console.log('OpsDck ' + url)
    if (portable) console.log('关闭本窗口即停止 OpsDck。')
    if (settings.browser ?? portable) openBrowser(url)
  }

  server.on('error', (error) => {
    // A portable copy is usually started by double-clicking, where a port clash
    // must not be a dead end. Fall back to any free port once and say so.
    if (error.code === 'EADDRINUSE' && !fallback && port !== 0) {
      fallback = true
      console.error(`OpsDck: 端口 ${port} 已被占用，改用随机空闲端口`)
      server.listen(0, '127.0.0.1', listening)
      return
    }
    console.error(`OpsDck: 无法启动本地服务 ${error.message}`)
    process.exit(1)
  })
  server.listen(port, '127.0.0.1', listening)
}

function main() {
  let settings
  try {
    settings = options(process.argv.slice(2))
  } catch (error) {
    console.error(`OpsDck: ${error.message}`)
    process.exitCode = 1
    return
  }
  if (settings.help) return console.log(help)
  if (settings.version) return console.log(version)
  if (!Number.isInteger(settings.port) || settings.port < 0 || settings.port > 65535) {
    console.error('OpsDck: 端口无效，请使用 --port=0..65535')
    process.exitCode = 1
    return
  }
  start(settings)
}

main()
