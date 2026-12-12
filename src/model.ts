export type Host = {
  id: string
  name: string
  group: string
  host: string
  port: number
  username: string
  demo?: boolean
}
export type Auth = { password: string } | { privateKey: string; passphrase: string }
export type Container = {
  id: string
  name: string
  image: string
  state: string
  status: string
  ports: string
  cpu?: number
  memory?: number
}
export type Proc = {
  pid: number
  user: string
  name: string
  cpu: number
  memory: number
  container?: string
}
export type Snapshot = {
  cpu: number
  memoryUsed: number
  memoryTotal: number
  diskUsed: number
  diskTotal: number
  rx: number
  tx: number
  uptime: number
  cores: number
  os: string
  hostname: string
  processes: Proc[]
}
export type Entry = { name: string; kind: 'file' | 'dir' | 'link'; size: number; mode: string; mtime: number }
export type Verb = 'start' | 'stop' | 'restart'
export type Tab = 'containers' | 'processes' | 'files' | 'cluster'
export type Engine = 'swarm' | 'k8s'
export type Cluster = {
  name: string
  nodes: { name: string; role: string; status: string; version: string }[]
  workloads: {
    name: string
    namespace: string
    kind: string
    ready: number
    desired: number
    image: string
  }[]
}
export type Message =
  | { type: 'verify' | 'ready'; fingerprint: string }
  | { type: 'output'; id: string; data: string }
  | { type: 'exit'; id: string }
  | { type: 'error'; message: string; fatal?: boolean; id?: string }
  | ({ type: 'metrics'; error?: string } & Snapshot)
  | { type: 'containers'; items: Container[]; error?: string }
  | { type: 'cluster'; engine: Engine; cluster?: Cluster; error?: string }
  | { type: 'action'; id: string; action: Verb; error?: string }
  | { type: 'logs'; id: string; data: string; error?: string }
  | { type: 'ls'; path: string; items: Entry[]; error?: string }
  | { type: 'read'; path: string; data: string; error?: string }
export type Request =
  | { type: 'input'; id: string; data: string }
  | { type: 'resize'; id: string; cols: number; rows: number }
  | { type: 'open'; id: string; cols: number; rows: number; container?: string }
  | { type: 'close'; id: string }
  | { type: 'logs'; id: string }
  | { type: 'containers' }
  | { type: 'action'; id: string; action: Verb }
  | { type: 'cluster'; engine: Engine }
  | { type: 'trust'; accept: boolean }
  | { type: 'ls'; path: string }
  | { type: 'read'; path: string }
export const labels = { start: '启动', stop: '停止', restart: '重启' }
export const human = (mib: number) =>
  mib >= 1024 ? (mib / 1024).toFixed(mib >= 102400 ? 0 : 1) + ' GB' : Math.round(mib) + ' MB'
export const rate = (v: number) =>
  v >= 1048576 ? (v / 1048576).toFixed(2) + ' MB/s' : (v / 1024).toFixed(1) + ' KB/s'
export const duration = (s: number) =>
  (s >= 86400 ? Math.floor(s / 86400) + ' 天 ' : '') +
  Math.floor((s / 3600) % 24) +
  ' 时 ' +
  Math.floor((s / 60) % 60) +
  ' 分'
export const endpoint = (h: Host) => JSON.stringify([h.host.toLowerCase(), h.port])
export function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('opsdck.' + key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function save(key: string, value: unknown) {
  try {
    localStorage.setItem('opsdck.' + key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
export const snippets = [
  ['查看磁盘空间', 'df -h'],
  ['查看内存', 'free -h'],
  ['进程排行', 'ps aux --sort=-%cpu | head'],
  ['运行中的容器', 'docker ps'],
  ['系统负载', 'uptime'],
]
