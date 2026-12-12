import type { Host, Snapshot, Container, Message, Request, Entry } from './model'

export const examples: Host[] = [
  ['prod-web-01', '生产环境', '10.0.1.12'],
  ['prod-api-02', '生产环境', '10.0.1.18'],
  ['prod-db-01', '生产环境', '10.0.1.25'],
  ['staging-01', '测试环境', '10.0.2.11'],
  ['dev-server', '测试环境', '10.0.2.13'],
  ['home-nas', '个人设备', '192.168.1.20'],
].map(([name, group, host], i) => ({
  id: 'demo' + i,
  name,
  group,
  host,
  username: i === 5 ? 'admin' : 'root',
  port: 22,
  demo: true,
}))

const now = Date.now() / 1000
const containers = [
  ['nginx-proxy', 'nginx:1.27-alpine', '80:80, 443:443', 1.2, 38, 14],
  ['api-server', 'node:20-alpine', '3000:3000', 8.6, 326, 7],
  ['postgres-db', 'postgres:16.2', '5432:5432', 4.3, 842, 21],
  ['redis-cache', 'redis:7.2-alpine', '6379:6379', 0.5, 68, 21],
  ['grafana', 'grafana/grafana:11', '3200:3000', 2.1, 121, 4],
  ['worker', 'python:3.12-slim', '', 0, 0, 0],
] as const
const procs = ['node', 'postgres', 'grafana', 'nginx', 'redis-server', 'dockerd', 'sshd', 'systemd']
function sample(t: number): Snapshot {
  const noise = (a: number) => Math.abs(Math.sin(a * 83.133) * 5381.633) % 1
  const rx = (1.1 + Math.sin(t / 3) * 0.3 + noise(t) ** 3 * 2.1) * 1048576
  const tx = (0.25 + Math.cos(t / 4) * 0.2 + noise(t + 2.3) ** 3 * 1.1) * 1048576
  return {
    cpu: 15 + Math.sin(t / 4) * 6 + noise(t - 0.2) ** 2 * 15 + noise(t + 2) ** 9 * 24,
    memoryTotal: 16384,
    memoryUsed: 6670 + Math.cos(t / 6) * 420 + noise(t) * 315 + Math.sin(t / 2.2) * 210,
    diskUsed: 106496,
    diskTotal: 256000,
    rx,
    tx,
    uptime: 18 * 86400 + 20342 + Math.floor(Date.now() / 1000 - now),
    hostname: 'prod-web-01',
    os: 'Ubuntu 22.04.5 LTS',
    cores: 8,
    processes: [],
  }
}
const directory: Record<string, string[]> = {
  '/': ['etc', 'var', 'root', 'opt', 'home'],
  '/etc': ['hostname', 'hosts', 'os-release'],
  '/var': ['log'],
  '/var/log': ['syslog'],
  '/root': ['.ssh', 'projects', 'docker-compose.yml', '.bashrc', 'deploy.sh'],
  '/root/.ssh': [],
  '/root/projects': ['README.md'],
  '/home': [],
  '/opt': ['app'],
  '/opt/app': ['README.md'],
}
const textFiles: Record<string, string> = {
  'docker-compose.yml': 'services:\n  nginx:\n    image: nginx:1.27-alpine\n    ports:\n      - "80:80"\n',
  'os-release': 'PRETTY_NAME="Ubuntu 22.04.5 LTS"',
  hosts: '127.0.0.1 localhost',
  '.bashrc': "alias ll='ls -la'",
  'README.md': '# OpsDck\n本目录仅用于演示。',
  'deploy.sh': '#!/bin/sh\ndocker compose up -d',
}

const esc = '\x1b['
const tint = (n: number, s: string) => esc + n + 'm' + s + esc + '0m'
const blue = (s: string) => tint(94, s)
const green = (s: string) => tint(92, s)
const faint = (s: string) => tint(90, s)
const red = (s: string) => tint(91, s)

// A small terminal-rendered circle of friends using half-block characters.
function logo() {
  const angle = (i: number) => (i * 2 * Math.PI) / 3 + Math.PI
  function ink(x: number, y: number) {
    for (const i of [0, 1, 2]) {
      const dx = Math.cos(angle(i)),
        dy = Math.sin(angle(i))
      const d = Math.hypot(x - 8.6 * dx, y - 8.6 * dy)
      if (d < 1.8) return true
      if (d < 2.9 || (x * dx + y * dy < 0 && Math.abs(x * dy - y * dx) < 0.44)) return false
    }
    return Math.hypot(x, y) > 4.65 && Math.hypot(x, y) < 7.95
  }
  return Array.from({ length: 10 }, (_, y) =>
    Array.from({ length: 24 }, (_, x) => {
      const top = ink((x - 12) * 0.85, y * 2 - 9.5),
        bot = ink((x - 12) * 0.85, y * 2 - 8.5)
      return top ? (bot ? esc + '101m ' + esc + '49m' : '▀') : bot ? '▄' : ' '
    }).join(''),
  )
}

type Shell = {
  line: string
  history: string[]
  at: number
  container?: Container
  cols: number
  rows: number
}
export class Demo {
  tick = 0
  host: Host
  items: Container[]
  shells = new Map<string, Shell>()
  emit: (msg: Message) => void
  constructor(host: Host, emit: (msg: Message) => void) {
    this.host = host
    this.emit = emit
    this.tick = Number(host.id.at(-1)) * 20
    this.items = containers.map(([name, image, ports, cpu, memory, days], i) => ({
      name,
      image,
      ports,
      cpu,
      memory,
      id: 'a34c29e2b80' + i,
      state: days ? 'running' : 'exited',
      status: days ? 'Up ' + days + ' days' : 'Exited (0) 2 hours ago',
    }))
    if (host.id !== 'demo0') this.items = this.items.slice((this.tick / 20) % 4)
  }
  stats() {
    const data = sample(++this.tick)
    data.hostname = this.host.name
    data.processes = procs
      .map((name, i) => {
        const item = this.items.find((c) => c.image.startsWith(name === 'redis-server' ? 'redis' : name))
        return {
          name,
          pid: [1386, 2451, 3012, 1156, 829, 652, 496, 1][i],
          cpu: item?.cpu ?? 0.2,
          memory: item?.memory ?? 18,
          user: ['node', 'postgres', 'grafana', 'www-data', 'redis'][i] ?? 'root',
          container: item?.id,
        }
      })
      .filter((p) => !p.container || this.items.some((c) => c.id === p.container && c.state === 'running'))
    return data
  }
  prompt(s: Shell) {
    return s.container
      ? green(s.container.name) + ' ' + blue('/') + ' # '
      : green(this.host.username + '@' + this.host.name) +
          ':' +
          blue('~') +
          (this.host.username === 'root' ? '# ' : '$ ')
  }
  info(s: Shell) {
    const id = this.host.username + '@' + this.host.name
    const lines = [
      green(id),
      faint('─'.repeat(id.length)),
      blue('OS       ') + 'Ubuntu 22.04.5 LTS x86_64',
      blue('Kernel   ') + '5.15.0-122-generic',
      blue('Uptime   ') + '18 days, 5 hours, 39 mins',
      blue('Shell    ') + 'bash 5.1.16',
      blue('CPU      ') + 'AMD EPYC 7B13 (8) @ 2.45 GHz',
      blue('Memory   ') + '6.8 GiB / 16.0 GiB',
      '',
      [100, 101, 102, 103, 104, 105, 106, 107].map((n) => tint(n, '   ')).join(''),
    ]
    const art = logo()
    return lines.map((line, i) => (s.cols > 65 ? red(art[i]) + '  ' : '') + line).join('\r\n')
  }
  open(id: string, cols: number, rows: number, container?: string) {
    const s = {
      line: '',
      history: [] as string[],
      at: 0,
      container: this.items.find((c) => c.id === container),
      cols,
      rows,
    }
    this.shells.set(id, s)
    let text = ''
    if (!s.container) {
      const last = new Date(Date.now() - 1872000)
      text =
        faint(
          'Last login: ' +
            (cols < 58 ? last.toTimeString().slice(0, 8) : last.toUTCString()) +
            ' from 10.0.0.8',
        ) + '\r\n'
      if (rows >= 14 && cols >= 40) {
        text += this.prompt(s) + 'fastfetch\r\n' + this.info(s) + '\r\n\r\n'
        s.history.push('fastfetch')
        s.at = 1
      } else text += blue('Ubuntu 22.04.5 LTS') + '  ' + faint('·  输入 help 查看演示命令') + '\r\n'
    }
    this.emit({ type: 'output', id, data: text + this.prompt(s) })
  }
  command(line: string, s: Shell) {
    const list = this.items.filter((c) => c.state === 'running')
    const start = line.trim().split(' ')[0]
    switch (start) {
      case '':
        return ''
      case 'fastfetch':
      case 'neofetch':
        return this.info(s)
      case 'echo':
        return line.slice(5)
      case 'hostname':
        return this.host.name
      case 'whoami':
        return this.host.username
      case 'pwd':
        return s.container ? '/' : '/root'
      case 'uname':
        return 'Linux ' + this.host.name + ' 5.15.0-122-generic x86_64 GNU/Linux'
      case 'date':
        return new Date().toString()
      case 'uptime':
        return (
          new Date().toTimeString().slice(0, 8) + ' up 18 days, 5:39, 1 user, load average: 0.28, 0.41, 0.32'
        )
      case 'ls':
        return blue('projects  ') + green('deploy.sh  ') + 'docker-compose.yml'
      case 'help':
        return '演示终端 · 可用命令\r\nfastfetch  ls  whoami  hostname  docker ps  ps  free  uptime  date  pwd  uname  echo  df  clear  exit'
      case 'df':
        return 'Filesystem     Size  Used  Avail  Use%  Mounted on\r\n/dev/vda1      250G  104G   146G   42%  /'
      case 'free':
        return '         total    used    free\r\nMem:      16Gi   6.8Gi   9.2Gi'
      case 'ps':
      case 'top':
        return this.stats()
          .processes.map((p) => [p.pid, p.user, p.cpu + '%', p.name].join('\t'))
          .join('\r\n')
      case 'docker':
        if (line.trim().startsWith('docker ps'))
          return [
            'CONTAINER ID   NAMES            STATUS',
            ...(line.includes('-a') ? this.items : list).map(
              (c) => c.id + '   ' + c.name.padEnd(17) + c.status,
            ),
          ].join('\r\n')
        break
    }
    return faint('当前为演示会话，输入 help 查看命令。连接真实主机后可使用完整 Shell。')
  }
  input(id: string, data: string) {
    const s = this.shells.get(id)
    if (!s) return
    let out = ''
    if (data === '\x1b[A' || data === '\x1b[B') {
      s.at = Math.min(s.history.length, Math.max(0, s.at + (data.endsWith('A') ? -1 : 1)))
      s.line = s.history[s.at] ?? ''
      out = '\r' + esc + '2K' + this.prompt(s) + s.line
    } else if (!data.startsWith('\x1b'))
      for (const char of data) {
        if (char === '\r' || char === '\n') {
          const line = s.line.trim()
          if (line === 'exit') {
            this.shells.delete(id)
            this.emit({ type: 'exit', id })
            return
          }
          if (line) s.history.push(line)
          s.at = s.history.length
          const answer = this.command(line, s)
          out += line === 'clear' ? esc + '2J' + esc + 'H' : '\r\n' + (answer ? answer + '\r\n' : '')
          out += this.prompt(s)
          s.line = ''
        } else if (char === '\u007f' || char === '\b') {
          if (s.line) {
            out += '\b \b'
            s.line = s.line.slice(0, -1)
          }
        } else if (char === '\x03') {
          s.line = ''
          out += '^C\r\n' + this.prompt(s)
        } else if (char >= ' ' && s.line.length < 2048) {
          out += char
          s.line += char
        }
      }
    this.emit({ type: 'output', id, data: out })
  }
  send(m: Request) {
    switch (m.type) {
      case 'input':
        this.input(m.id, m.data)
        break
      case 'open':
        this.open(m.id, m.cols, m.rows, m.container)
        break
      case 'close':
        this.shells.delete(m.id)
        break
      case 'resize': {
        const s = this.shells.get(m.id)
        if (s) Object.assign(s, { cols: m.cols, rows: m.rows })
        break
      }
      case 'cluster': {
        const kube = m.engine === 'k8s'
        const nodes = examples.slice(0, 3).map((h, i) => ({
          name: h.name,
          role: kube ? (i ? 'worker' : 'control-plane') : i ? 'Reachable' : 'Leader',
          status: 'Ready',
          version: kube ? 'v1.34.1+k3s1' : '28.1.1',
        }))
        const workloads = this.items.map((c) => ({
          name: c.name,
          namespace: kube ? 'production' : 'ops',
          kind: kube ? 'Deployment' : 'replicated',
          ready: c.state === 'running' ? 2 : 0,
          desired: 2,
          image: c.image,
        }))
        this.emit({
          type: 'cluster',
          engine: m.engine,
          cluster: { name: kube ? 'demo-k3s' : 'demo-swarm', nodes, workloads },
        })
        break
      }
      case 'containers':
        this.emit({ type: 'containers', items: [...this.items] })
        break
      case 'action': {
        const stop = m.action === 'stop'
        this.items = this.items.map((c) =>
          c.id === m.id
            ? {
                ...c,
                state: stop ? 'exited' : 'running',
                status: stop ? 'Exited (0) just now' : 'Up a few seconds',
                cpu: stop ? 0 : 1.2,
                memory: stop ? 0 : 38,
              }
            : c,
        )
        this.emit(m)
        break
      }
      case 'logs': {
        const item = this.items.find((c) => c.id === m.id)
        this.emit({
          ...m,
          data: [
            'Initializing ' + item?.name,
            'Loading configuration',
            'Connected to network',
            'Service ready',
            item?.state === 'running' ? 'Health check passed' : 'Shutting down',
          ]
            .map((t, i) => new Date(Date.now() - (6 - i) * 11000).toISOString() + '  ' + t)
            .join('\n'),
        })
        break
      }
      case 'ls': {
        const path = m.path === '.' ? '/root' : m.path
        const items: Entry[] = (directory[path] ?? []).map((name) => {
          const dir = !!directory[(path === '/' ? '' : path) + '/' + name]
          return {
            name,
            kind: dir ? 'dir' : 'file',
            mode: dir ? 'drwxr-xr-x' : '-rw-r--r--',
            size: dir ? 4096 : (textFiles[name]?.length ?? 12),
            mtime: now - 19044,
          }
        })
        this.emit({ type: 'ls', path, items, error: directory[path] ? undefined : '目录不存在' })
        break
      }
      case 'read':
        this.emit({ ...m, data: textFiles[m.path.split('/').pop()!] ?? this.host.name })
        break
    }
  }
}
