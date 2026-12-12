import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Demo } from './demo'
import { endpoint, labels, save, stored } from './model'
import type { Auth, Host, Snapshot, Message, Container, Entry, Verb, Request, Engine, Cluster } from './model'

export const theme = {
  background: '#0d1017',
  foreground: '#d6dce8',
  cursor: '#b7d2ff',
  selectionBackground: '#304465',
  black: '#151921',
  red: '#f17375',
  green: '#52c98f',
  yellow: '#dfae6a',
  blue: '#578bee',
  magenta: '#ac8eed',
  cyan: '#53b9d0',
  white: '#b7c3d6',
  brightBlack: '#8a96ac',
  brightRed: '#ff805d',
  brightGreen: '#59d99b',
  brightYellow: '#f7c875',
  brightBlue: '#73aaff',
  brightMagenta: '#c597fb',
  brightCyan: '#6bd6e9',
  brightWhite: '#e2ebff',
}
// Largest slice of pasted text sent in one WebSocket frame.
const paste = 32 * 1024

export class Pane {
  id: string
  name: string
  term: Terminal
  fit = new FitAddon()
  ended = false
  constructor(id: string, name: string, session: Session) {
    this.id = id
    this.name = name
    const term = (this.term = new Terminal({
      fontFamily: '"JetBrains Mono Variable",Consolas,monospace',
      fontSize: 14,
      scrollback: 5000,
      cursorBlink: true,
      cursorStyle: 'block',
      theme,
      lineHeight: 1.26,
      allowProposedApi: false,
    }))
    term.loadAddon(this.fit)
    term.onData((data) => {
      if (this.ended) return
      // A paste arrives as one string. Sending it as a single frame would exceed
      // the gateway's frame limit and drop the whole session, so feed the remote
      // PTY in slices. Never split a surrogate pair across two frames.
      for (let start = 0; start < data.length; start += paste) {
        let end = Math.min(start + paste, data.length)
        if (end < data.length) {
          const unit = data.charCodeAt(end - 1)
          if (unit >= 0xd800 && unit <= 0xdbff) end--
        }
        session.send({ type: 'input', id, data: data.slice(start, end) })
      }
    })
    term.onResize(({ cols, rows }) => {
      session.send({ type: 'resize', id, cols, rows })
      session.update()
    })
    term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && ['k', ','].includes(e.key.toLowerCase())))
  }
}

export class Session {
  readonly id = crypto.randomUUID()
  host: Host
  update: () => void
  toast: (s: string) => void
  state: 'connecting' | 'verify' | 'ready' | 'closed' = 'connecting'
  fingerprint = ''
  error = ''
  panes: Pane[]
  active = 0
  history: Snapshot[] = []
  times: number[] = []
  metricsError = ''
  containers?: Container[]
  containerError = ''
  busy = false
  working = ''
  rank?: 'cpu' | 'memory'
  engine?: Engine
  cluster?: Cluster
  clusterError = ''
  checking = false
  files?: Entry[]
  directory = '.'
  listing = false
  fileError = ''
  viewer?: { title: string; data?: string; error?: string; id?: string; path?: string }
  interval = 3
  private socket?: WebSocket
  private demo?: Demo
  private timer?: number
  private disposed = false
  onMounted?: () => void
  private demoOpened = false
  showDemoTerminal() {
    if (!this.demo || this.demoOpened) return
    this.demoOpened = true
    const { cols, rows } = this.panes[0].term
    this.demo.open('main', cols, rows)
  }
  constructor(host: Host, update: () => void, toast: (s: string) => void) {
    this.host = host
    this.update = update
    this.toast = toast
    this.panes = [new Pane('main', host.name, this)]
  }
  get metrics() {
    return this.history.at(-1)
  }
  get pane() {
    return this.panes[this.active]
  }
  get ready() {
    return this.state === 'ready'
  }
  async connect(auth?: Auth) {
    if (this.disposed) return
    const { cols, rows } = this.pane.term
    const { host, port, username } = this.host
    if (this.host.demo) {
      this.demo = new Demo(this.host, this.receive)
      this.state = 'ready'
      this.history = Array.from({ length: 48 }, () => this.demo!.stats())
      this.times = this.history.map((_, i) => Date.now() - (47 - i) * 3000)
      if (this.pane.term.element?.clientWidth) this.showDemoTerminal()
      this.loadContainers()
      this.setInterval(3)
      return
    }
    try {
      const res = await fetch('/api/session', { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const { token } = await res.json()
      if (this.disposed) return
      const ws = (this.socket = new WebSocket('ws://' + location.host + '/ws', ['opsdck', token]))
      ws.onopen = () => {
        const fingerprint = stored<Record<string, string>>('known', {})[endpoint(this.host)]
        ws.send(JSON.stringify({ type: 'connect', host, port, username, ...auth, fingerprint, cols, rows }))
        auth = undefined
        ws.onopen = null
      }
      ws.onmessage = (e) => this.receive(JSON.parse(e.data))
      ws.onclose = () => this.fail('会话已断开')
      ws.onerror = () => this.fail('无法连接本地 OpsDck 服务')
    } catch {
      this.fail('本地服务未就绪，请确认已启动 OpsDck')
    }
  }
  private fail(message: string) {
    if (this.disposed || this.state === 'closed') return
    this.error = message
    this.state = 'closed'
    this.busy = false
    this.checking = false
    this.listing = false
    this.working = ''
    for (const p of this.panes) p.ended = true
    this.update()
  }
  send(msg: Request) {
    if (this.disposed || (!this.ready && msg.type !== 'trust')) return
    if (this.demo) this.demo.send(msg)
    else if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg))
  }
  refresh() {
    if (this.demo) this.receive({ type: 'metrics', ...this.demo.stats() })
    else if (this.ready) this.socket?.send(JSON.stringify({ type: 'sample' }))
  }
  setInterval(seconds: number) {
    this.interval = seconds
    clearInterval(this.timer)
    if (this.demo) {
      if (seconds) this.timer = window.setInterval(() => this.refresh(), seconds * 1000)
    } else if (this.ready) this.socket?.send(JSON.stringify({ type: 'interval', seconds }))
    this.update()
  }
  private receive = (m: Message) => {
    if (this.disposed) return
    switch (m.type) {
      case 'verify':
        this.fingerprint = m.fingerprint
        this.state = 'verify'
        break
      case 'ready':
        this.state = 'ready'
        this.fingerprint = m.fingerprint
        if (!save('known', { ...stored('known', {}), [endpoint(this.host)]: m.fingerprint }))
          this.toast('未能在本机记住主机指纹')
        for (const {
          id,
          term: { cols, rows },
        } of this.panes)
          this.send({ type: 'resize', id, rows, cols })
        this.loadContainers()
        break
      case 'output':
        this.panes.find((p) => p.id === m.id)?.term.write(m.data)
        return
      case 'exit': {
        const p = this.panes.find((p) => p.id === m.id)
        if (!p) return
        p.ended = true
        p.term.writeln('\r\n\x1b[90m[终端已退出]\x1b[0m')
        if (this.panes.length === 1) {
          this.fail('终端已退出')
          this.socket?.close()
          clearInterval(this.timer)
        }
        break
      }
      case 'metrics':
        this.metricsError = m.error ?? ''
        if (!m.error) {
          this.history = [...this.history.slice(-47), m]
          this.times = [...this.times.slice(-47), Date.now()]
        }
        break
      case 'containers':
        this.busy = false
        this.containerError = m.error ?? ''
        this.containers = m.items
        break
      case 'cluster':
        this.checking = false
        this.clusterError = m.error ?? ''
        this.cluster = m.cluster
        break
      case 'action':
        this.working = ''
        this.toast(
          m.error ||
            '已' + labels[m.action] + ' ' + (this.containers?.find((c) => c.id === m.id)?.name ?? m.id),
        )
        this.loadContainers()
        this.refresh()
        break
      case 'ls':
        this.listing = false
        this.fileError = m.error ?? ''
        if (!m.error || m.items?.length) {
          this.directory = m.path
          this.files = m.items
        }
        break
      case 'logs':
        if (this.viewer?.id === m.id) this.viewer = { ...this.viewer, data: m.data, error: m.error }
        break
      case 'read':
        if (this.viewer?.path === m.path) this.viewer = { ...this.viewer, data: m.data, error: m.error }
        break
      case 'error':
        if (m.fatal) this.fail(m.message)
        else this.toast(m.message)
        break
    }
    this.update()
  }
  inspect(engine: Engine) {
    if (!this.ready || this.checking) return
    this.engine = engine
    this.clusterError = ''
    this.cluster = undefined
    this.checking = true
    this.send({ type: 'cluster', engine })
    this.update()
  }
  loadContainers() {
    if (!this.ready || this.busy) return
    this.busy = true
    this.send({ type: 'containers' })
    this.update()
  }
  action(c: Container, action: Verb) {
    if (this.working || !this.ready) return
    this.working = c.id
    this.send({ type: 'action', id: c.id, action })
    this.update()
  }
  ls(path: string) {
    if (!this.ready || this.listing) return
    this.listing = true
    this.send({ type: 'ls', path })
    this.update()
  }
  preview(target: string | Container) {
    if (typeof target === 'string') {
      this.viewer = { title: target, path: target }
      this.send({ type: 'read', path: target })
    } else {
      this.viewer = { title: target.name + ' · 最近日志', id: target.id }
      this.send({ type: 'logs', id: target.id })
    }
    this.update()
  }
  split(container?: Container) {
    if (!this.ready) return
    if (this.panes.length >= 2) {
      this.toast('请先关闭一个分屏，再打开新终端')
      return
    }
    const pane = new Pane(crypto.randomUUID(), container?.name ?? this.host.name, this)
    this.panes.push(pane)
    this.active = 1
    this.send({
      type: 'open',
      id: pane.id,
      container: container?.id,
      cols: Math.max(30, Math.floor(this.panes[0].term.cols / 2)),
      rows: this.panes[0].term.rows,
    })
    this.update()
  }
  unsplit(i: number) {
    if (this.panes.length === 1) return
    const [p] = this.panes.splice(i, 1)
    this.active = 0
    if (!p.ended) this.send({ type: 'close', id: p.id })
    p.term.dispose()
    if (this.pane.ended) {
      this.fail('终端已退出')
      this.socket?.close()
      clearInterval(this.timer)
    }
    this.update()
  }
  dispose() {
    this.disposed = true
    this.onMounted = undefined
    clearInterval(this.timer)
    this.socket?.close()
    this.panes.forEach((p) => p.term.dispose())
  }
}
