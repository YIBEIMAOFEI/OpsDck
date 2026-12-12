import { useState } from 'react'
import type { FormEvent } from 'react'
import {
  Search,
  Server,
  Terminal,
  FileKey2,
  Plus,
  KeyRound,
  ShieldCheck,
  Trash2,
  FlaskConical,
} from 'lucide-react'
import { Modal, Button } from './ui'
import { endpoint, stored, save, snippets } from './model'
import type { Host, Auth } from './model'
import type { Session } from './session'

type ConnectProps = {
  close: () => void
  initial: Host
  hostList: Host[]
  submit: (h: Host, auth?: Auth) => void
  remove: () => void
}
export function Connect({ initial, hostList, close, submit, remove }: ConnectProps) {
  const [mode, setMode] = useState<'password' | 'key'>('password')
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [confirm, ask] = useState(false)
  const [known, setKnown] = useState(stored<Record<string, string>>('known', {})[endpoint(initial)])
  const exists = !!initial.id
  function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const val = (name: string) => String(data.get(name) ?? '')
    const host = val('host').trim(),
      username = val('username').trim()
    if (!host || !username || /[\s/]/.test(host)) return setError('请填写有效的主机地址和用户名')
    const item = {
      id: initial.id || crypto.randomUUID(),
      name: val('name').trim() || host,
      group: val('group').trim() || '我的主机',
      host,
      username,
      port: Number(val('port')),
    }
    if ((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'save') return submit(item)
    const auth =
      mode === 'password' ? { password: val('password') } : { privateKey: key, passphrase: val('passphrase') }
    if (mode === 'key' && !key.trim()) return setError('请选择或粘贴私钥')
    submit(item, auth)
  }
  return (
    <Modal title={exists ? '连接主机' : '新建连接'} close={close}>
      <form autoComplete="off" onSubmit={handle}>
        <div className="content fields">
          <div className="pair">
            <label>
              连接名称
              <input
                data-initial={!exists || undefined}
                placeholder="默认使用主机地址"
                name="name"
                maxLength={80}
                defaultValue={initial.name}
              />
            </label>
            <label>
              分组
              <input
                name="group"
                list="groups"
                placeholder="我的主机"
                maxLength={60}
                defaultValue={initial.group}
              />
            </label>
            <datalist id="groups">
              {[...new Set(hostList.map((h) => h.group))].map((g) => (
                <option key={g}>{g}</option>
              ))}
            </datalist>
          </div>
          <div className="pair target">
            <label>
              主机地址
              <input
                required
                placeholder="IP 地址或域名"
                name="host"
                maxLength={255}
                defaultValue={initial.host}
              />
            </label>
            <label>
              端口
              <input type="number" min={1} max={65535} required name="port" defaultValue={initial.port} />
            </label>
          </div>
          <div className="pair">
            <label>
              用户名
              <input required maxLength={128} name="username" defaultValue={initial.username} />
            </label>
            <label>
              认证方式
              <div className="segment">
                <button
                  type="button"
                  className={mode === 'password' ? 'current' : ''}
                  onClick={() => setMode('password')}
                >
                  <KeyRound size={14} />
                  密码
                </button>
                <button
                  type="button"
                  className={mode === 'key' ? 'current' : ''}
                  onClick={() => setMode('key')}
                >
                  <FileKey2 size={14} />
                  私钥
                </button>
              </div>
            </label>
          </div>
          {mode === 'password' ? (
            <label>
              密码
              <input
                data-initial={exists || undefined}
                name="password"
                type="password"
                autoComplete="new-password"
                placeholder="登录密码"
              />
            </label>
          ) : (
            <>
              <label>
                SSH 私钥
                <input
                  type="file"
                  aria-label="选择私钥文件"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    if (file.size > 128 * 1024) {
                      setKey('')
                      return setError('私钥文件过大')
                    }
                    try {
                      setKey(await file.text())
                      setError('')
                    } catch {
                      setError('读取私钥失败')
                    }
                  }}
                />
              </label>
              <textarea
                aria-label="粘贴私钥"
                className="mono"
                placeholder="或粘贴私钥内容"
                value={key}
                rows={3}
                maxLength={131072}
                onChange={(e) => setKey(e.target.value)}
                spellCheck="false"
              />
              <label>
                私钥口令
                <input autoComplete="new-password" type="password" name="passphrase" placeholder="可选" />
              </label>
            </>
          )}
          <div className="muted row">
            <ShieldCheck size={15} />
            连接信息保存在本机浏览器，密码和私钥仅用于本次连接。
          </div>
          {known && (
            <details>
              <summary>已信任的主机指纹</summary>
              <code>{known}</code>
              <button
                className="link"
                type="button"
                onClick={() => {
                  if (!window.confirm('仅在已核实主机密钥更换后清除记录，下次连接需重新验证。')) return
                  const keys = stored<Record<string, string>>('known', {})
                  delete keys[endpoint(initial)]
                  if (save('known', keys)) setKnown('')
                }}
              >
                清除旧指纹
              </button>
            </details>
          )}
          {error && <p className="warn">{error}</p>}
        </div>
        <footer>
          {exists && (
            <Button title="删除主机" onClick={() => ask(true)}>
              <Trash2 />
            </Button>
          )}
          <span className="spacer" />
          <button className="primary" value="connect" style={{ order: 1 }}>
            <Terminal size={16} />
            保存并连接
          </button>
          <button className="secondary" value="save">
            仅保存
          </button>
        </footer>
      </form>
      {confirm && (
        <Modal title="删除主机" close={() => ask(false)}>
          <div className="content">从本机移除 {initial.name} 的连接记录并关闭对应终端？</div>
          <footer>
            <button className="secondary" onClick={() => ask(false)}>
              取消
            </button>
            <button className="danger" onClick={remove}>
              删除
            </button>
          </footer>
        </Modal>
      )}
    </Modal>
  )
}
export function SearchPanel({
  hosts,
  close,
  open,
  create,
  s,
  insert,
}: {
  hosts: Host[]
  close: () => void
  open: (h: Host) => void
  create: () => void
  s?: Session
  insert: (cmd: string) => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const items = [
    ...hosts.map((h) => ({ name: h.name, meta: h.host, Icon: Server, run: () => open(h) })),
    ...(s?.ready
      ? snippets.map(([name, cmd]) => ({ name, meta: cmd, Icon: Terminal, run: () => insert(cmd) }))
      : []),
    { name: '新建连接', meta: 'SSH', Icon: Plus, run: create },
  ].filter((x) => (x.name + ' ' + x.meta).toLowerCase().includes(query.toLowerCase()))
  return (
    <Modal title="快速访问" close={close}>
      <label className="command-input row">
        <Search size={18} />
        <input
          data-initial
          placeholder="搜索主机或常用命令"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              items[index]?.run()
            }
            if (items.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault()
              const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              setIndex(next)
              document.getElementById('result' + next)?.scrollIntoView({ block: 'nearest' })
            }
          }}
        />
      </label>
      <div className="results">
        {items.map(({ Icon, name, meta, run }, i) => (
          <button
            id={'result' + i}
            key={i}
            onMouseMove={() => setIndex(i)}
            className={index === i ? 'highlight' : ''}
            onClick={run}
          >
            <Icon size={16} />
            {name}
            <span className="spacer" />
            <span className="mono muted">{meta}</span>
          </button>
        ))}
        {!items.length && <p className="muted">没有匹配的主机或命令</p>}
      </div>
    </Modal>
  )
}
export function Welcome({ newHost, demo }: { newHost: () => void; demo: () => void }) {
  return (
    <div className="welcome">
      <img src="/mark.svg" alt="" width={52} />
      <h2>连接你的第一台主机</h2>
      <p>通过 SSH 进入终端，查看主机资源和 Docker 容器。</p>
      <div className="row">
        <button className="primary" onClick={newHost}>
          <Plus size={16} />
          新建连接
        </button>
        <button className="secondary" onClick={demo}>
          <FlaskConical size={15} />
          体验演示
        </button>
      </div>
    </div>
  )
}
