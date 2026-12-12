import { createHash } from 'node:crypto'
import ssh2 from 'ssh2'
import { inspectCluster } from './clusters.mjs'
import { createLinux } from './linux.mjs'
import { remoteExec, remoteFiles } from './remote.mjs'

function dimensions({ cols, rows }) {
  const size = (n, fallback) => (Number.isInteger(n) && n > 0 && n <= 4096 ? n : fallback)
  return { cols: size(cols, 100), rows: size(rows, 30) }
}

function connectionError(error) {
  if (error.level === 'client-authentication') return 'SSH 认证失败，请检查用户名与登录凭据'
  if (error.level === 'client-timeout' || error.code === 'ETIMEDOUT') return 'SSH 连接超时'
  if (error.code === 'ECONNREFUSED') return '远程主机拒绝了 SSH 连接，请检查端口和服务状态'
  if (error.code === 'ENOTFOUND') return '无法解析主机地址'
  return 'SSH 连接异常，请检查网络与服务器状态'
}

export function createSession(ws) {
  const client = new ssh2.Client()
  const exec = (command, ms) => remoteExec(client, command, ms)
  const linux = createLinux(exec)
  const shells = new Map()
  let state = 'new',
    fingerprint,
    pendingTrust,
    poll,
    pendingJobs = 0
  const initialTimeout = setTimeout(() => stop('等待连接请求超时'), 15_000)

  function send(message) {
    if (ws.readyState !== ws.OPEN) return
    if (ws.bufferedAmount > 8 * 1024 * 1024) return ws.terminate()
    ws.send(JSON.stringify(message))
  }

  function stop(message) {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(initialTimeout)
    clearInterval(poll)
    if (message) send({ type: 'error', fatal: true, message })
    if (ws.readyState === ws.OPEN) ws.close()
    pendingTrust = undefined
    shells.clear()
    client.config.password = client.config.privateKey = undefined
    client.destroy()
  }

  ws.on('close', () => stop())
  ws.on('error', () => stop())
  client.on('error', (error) => stop(connectionError(error)))
  client.on('close', () => stop('SSH 连接已关闭'))

  function connect(message) {
    clearTimeout(initialTimeout)
    const { host, port = 22, username, password, privateKey, passphrase } = message
    if (
      typeof host !== 'string' ||
      !host ||
      host.length > 255 ||
      /[\s/\x00]/.test(host) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof username !== 'string' ||
      !username.trim() ||
      username.length > 256 ||
      [password, privateKey, passphrase, message.fingerprint].some((v) => v != null && typeof v !== 'string')
    ) {
      return stop('SSH 连接参数无效')
    }
    state = 'connecting'
    const initialSize = dimensions(message)
    fingerprint = message.fingerprint
    client.once('ready', () => {
      if (state === 'closed') return
      client.config.password = client.config.privateKey = undefined
      state = 'ready'
      send({ type: 'ready', fingerprint })
      openShell({ id: 'main', ...initialSize })
      sample()
      setPoll(3)
    })
    try {
      // Explicit options only. Never forward client-supplied sockets, agents or SSH options.
      client.connect({
        host,
        port,
        username,
        password,
        privateKey: privateKey || undefined,
        passphrase,
        readyTimeout: 90_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        hostVerifier(raw, verify) {
          const observed = 'SHA256:' + createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')
          if (fingerprint) {
            if (fingerprint === observed) return true
            stop('SSH 主机指纹不匹配，已中止连接。请独立核实主机密钥')
            return false
          }
          pendingTrust = (accept) => {
            if (accept) fingerprint = observed
            verify(accept)
          }
          state = 'verifying'
          send({ type: 'verify', fingerprint: observed })
        },
      })
    } catch {
      stop('无法初始化 SSH 连接，请检查私钥格式与口令')
    }
  }

  let sampling = false
  function setPoll(seconds) {
    if (![0, 3, 5, 10].includes(seconds)) throw new Error('采样间隔仅支持 0、3、5 或 10 秒')
    clearInterval(poll)
    if (seconds) poll = setInterval(sample, seconds * 1000)
  }

  async function sample() {
    if (sampling || state !== 'ready') return
    sampling = true
    try {
      send({ type: 'metrics', ...(await linux.sample()) })
    } catch (error) {
      send({ type: 'metrics', error: error.message })
    } finally {
      sampling = false
    }
  }

  function closeShell(id) {
    const shell = shells.get(id)
    if (!shell) return
    shells.delete(id)
    shell.channel?.close()
    send({ type: 'exit', id })
  }

  function openShell(message) {
    const { id, container } = message
    if (typeof id !== 'string' || !id || id.length > 128 || shells.has(id))
      throw new Error('终端 ID 无效或已存在')
    if (shells.size >= 12) throw new Error('单个 SSH 会话最多开启 12 个终端')
    const command = container == null ? null : linux.shellCommand(container)
    const pty = { term: 'xterm-256color', ...dimensions(message) }
    const shell = { input: '' }
    shells.set(id, shell)
    function opened(error, channel) {
      if (shells.get(id) !== shell) return channel?.close()
      if (error) {
        send({ type: 'error', id, message: '远程主机拒绝打开终端，请检查权限与会话数限制' })
        return closeShell(id)
      }
      shell.channel = channel
      const output = (data) => {
        if (shells.get(id) === shell) send({ type: 'output', id, data })
      }
      channel.setEncoding('utf8').on('data', output)
      channel.stderr.setEncoding('utf8').on('data', output)
      channel.on('error', () => {
        if (shells.get(id) === shell) send({ type: 'error', id, message: '终端通道异常' })
      })
      channel.on('close', () => {
        if (shells.get(id) === shell) closeShell(id)
      })
      if (shell.size) channel.setWindow(shell.size.rows, shell.size.cols, 0, 0)
      if (shell.input) channel.write(shell.input)
      shell.input = ''
    }
    if (command) client.exec(command, { pty }, opened)
    else client.shell(pty, opened)
  }

  async function request({ type, id, action, path, engine }) {
    const response = { type }
    if (type === 'cluster') response.engine = typeof engine === 'string' ? engine : ''
    if (type === 'containers') response.items = []
    if (type === 'action') Object.assign(response, { id, action })
    if (type === 'logs') Object.assign(response, { id, data: '' })
    if (type === 'ls') Object.assign(response, { path, items: [] })
    if (type === 'read') Object.assign(response, { path, data: '' })
    pendingJobs++
    try {
      if (pendingJobs > 6) throw new Error('远程请求过多，请稍后重试')
      if (type === 'cluster') {
        if (engine !== 'swarm' && engine !== 'k8s') throw new Error('不支持的集群引擎')
        response.cluster = await inspectCluster(exec, engine)
      } else if (type === 'containers') response.items = await linux.containers()
      else if (type === 'action') await linux.action(id, action)
      else if (type === 'logs') response.data = await linux.logs(id)
      else Object.assign(response, await remoteFiles(client, type, path))
    } catch (error) {
      response.error = error.message
    } finally {
      pendingJobs--
    }
    send(response)
  }

  function handle(message) {
    const { type, id } = message
    if (state === 'new') {
      if (type !== 'connect') return stop('请先建立 SSH 连接')
      return connect(message)
    }
    if (state === 'verifying' && type === 'trust') {
      const verify = pendingTrust
      pendingTrust = undefined
      if (message.accept !== true) {
        stop('已取消主机信任')
        return verify(false)
      }
      state = 'connecting'
      return verify(true)
    }
    if (state !== 'ready') return
    if (type === 'sample') return sample()
    if (type === 'interval') return setPoll(message.seconds)
    if (type === 'open') return openShell(message)
    if (type === 'close') return closeShell(id)
    if (['containers', 'action', 'logs', 'ls', 'read', 'cluster'].includes(type)) return request(message)
    const shell = shells.get(id)
    if (type === 'resize' && shell) {
      shell.size = dimensions(message)
      shell.channel?.setWindow(shell.size.rows, shell.size.cols, 0, 0)
    } else if (type === 'input' && shell && typeof message.data === 'string') {
      if ((shell.channel?.writableLength || shell.input.length) > 1024 * 1024) throw new Error('终端输入过快')
      if (shell.channel) shell.channel.write(message.data)
      else shell.input += message.data
    } else if (type !== 'resize' && type !== 'input') throw new Error('不支持此操作')
  }

  ws.on('message', (data, binary) => {
    if (binary) return stop('仅支持 JSON 消息')
    let message
    try {
      message = JSON.parse(data.toString())
    } catch {
      return stop('无效的 JSON 消息')
    }
    if (
      !message ||
      typeof message.type !== 'string' ||
      [message.id, message.action, message.path].some((v) => v != null && typeof v !== 'string')
    ) {
      return stop('无效的请求')
    }
    try {
      handle(message)
    } catch (error) {
      send({ type: 'error', id: message.id, message: error.message })
    }
  })
}
