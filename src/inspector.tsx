import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Box,
  Boxes,
  FileText,
  Folder,
  FolderOpen,
  ChartNoAxesColumn,
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  Ellipsis,
  RefreshCw,
  Search,
  X,
  SquareTerminal,
  ScrollText,
  CirclePlay,
  Square,
  RotateCw,
  ArrowUpRight,
  Link2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { siNginx, siPostgresql, siRedis, siNodedotjs, siGrafana, siPython, siMysql } from 'simple-icons'
import { human, labels } from './model'
import { Network } from 'lucide-react'
import { ClusterPanel } from './cluster'
import type { Container, Proc, Tab, Verb } from './model'
import type { Session } from './session'
import { Button, Modal, State, Status } from './ui'

const logos: Record<string, [string, string]> = {
  nginx: [siNginx.path, '#3bc782'],
  node: [siNodedotjs.path, '#86ca5d'],
  redis: [siRedis.path, '#ff6060'],
  postgres: [siPostgresql.path, '#699eec'],
  grafana: [siGrafana.path, '#ff973d'],
  python: [siPython.path, '#f8c855'],
  mysql: [siMysql.path, '#79bde8'],
}
const states: Record<string, string> = {
  running: '运行中',
  exited: '已停止',
  restarting: '重启中',
  created: '已创建',
  paused: '已暂停',
  dead: '异常',
  removing: '移除中',
}
function Logo({ image }: { image: string }) {
  const icon = logos[image.split(':')[0].split('/').pop()!]
  if (!Array.isArray(icon)) return <Box size={16} className="blue" />
  return (
    <svg width="17" height="17" fill={icon[1]} viewBox="0 0 24 24">
      <path d={icon[0]} />
    </svg>
  )
}
function Rows({ children, empty }: { children: ReactNode; empty?: string }) {
  return empty ? <State>{empty}</State> : <div className="table-wrap">{children}</div>
}
export function Inspector({
  s,
  close,
  tall,
  toggle,
}: {
  s: Session
  close: () => void
  tall: boolean
  toggle: () => void
}) {
  const [tab, setTab] = useState<Tab>('containers')
  const [query, setQuery] = useState<string | null>(null)
  const [sort, setSort] = useState<'memory' | 'cpu'>('cpu')
  const [asc, setAsc] = useState(false)
  const [choice, choose] = useState<Container>()
  const [process, select] = useState<Proc>()
  const [verb, setVerb] = useState<Verb>()
  const [path, setPath] = useState<string>()
  const [pulse, setPulse] = useState(false)
  const all = s.containers ?? []
  const list = s.metrics?.processes ?? []
  const containers = all.filter((c) => matches([c.name, c.image, c.ports, c.id].join(' ')))
  const processes = list
    .filter((p) => matches([p.pid, p.name, p.user, p.container, related(p)?.name].join(' ')))
    .sort((a, b) => (a[sort] - b[sort]) * (asc ? 1 : -1))
  const dir = s.directory
  const files = s.files
    ?.filter((f) => matches(f.name))
    .sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name))
  const printing = s.listing || (tab === 'containers' && s.busy) || (tab === 'cluster' && s.checking) || pulse
  function related(p: Proc) {
    return p.container ? all.find((c) => c.id.startsWith(p.container!)) : undefined
  }
  function matches(text: string) {
    return !query || text.toLowerCase().includes(query.trim().toLowerCase())
  }
  function change(value: Tab) {
    setQuery(null)
    setTab(value)
    setPath(undefined)
  }
  function reload() {
    if (tab === 'cluster') {
      if (s.engine) s.inspect(s.engine)
    } else if (tab === 'files') s.ls(dir)
    else if (tab === 'processes') {
      s.refresh()
      setPulse(true)
      window.setTimeout(() => setPulse(false), 500)
    } else s.loadContainers()
  }
  useEffect(() => {
    if (!s.rank) return
    setSort(s.rank)
    setAsc(false)
    change('processes')
    s.rank = undefined
  })
  useEffect(() => {
    if (!s.ready) return
    if (tab === 'files' && !s.files && !s.listing) s.ls('.')
    if (tab === 'containers' && s.interval) {
      const id = setInterval(
        () => {
          if (!document.hidden && !s.working && !s.containerError) s.loadContainers()
        },
        Math.max(10000, s.interval * 2000),
      )
      return () => clearInterval(id)
    }
  }, [s, tab, s.state, s.interval])
  function sortBy(key: 'memory' | 'cpu') {
    return (
      <button
        className="row"
        onClick={() => {
          setSort(key)
          setAsc(key === sort ? !asc : false)
        }}
      >
        {key === 'cpu' ? 'CPU' : '内存'}{' '}
        {key === sort && (asc ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
    )
  }
  function actions(c: Container) {
    return (
      <div className="row actions">
        <Button
          title={'进入终端 ' + c.name}
          disabled={!s.ready || c.state !== 'running'}
          onClick={() => s.split(c)}
        >
          <SquareTerminal />
        </Button>
        <Button title={'查看日志 ' + c.name} disabled={!s.ready} onClick={() => s.preview(c)}>
          <ScrollText />
        </Button>
        <Button title={'管理 ' + c.name} onClick={() => choose(c)}>
          <Ellipsis />
        </Button>
      </div>
    )
  }
  const hint = query ? '没有匹配的结果' : ''
  const parent = dir.split('/').slice(0, -1).join('/') || '/'
  return (
    <section className="inspector">
      <div className="strip tools">
        {(
          [
            ['containers', Boxes, '容器', all.length],
            ['processes', ChartNoAxesColumn, '进程', list.length],
            ['files', FolderOpen, '文件', 0],
            ['cluster', Network, '集群', 0],
          ] as const
        ).map(([id, Icon, title, count]) => (
          <button key={id} className={'tab ' + (tab === id ? 'selected' : '')} onClick={() => change(id)}>
            <Icon size={16} />
            {title}
            {count > 0 && <span className="count">{count}</span>}
          </button>
        ))}
        <span className="spacer" />
        {tab === 'cluster' ? null : query !== null ? (
          <div className="filter row">
            <input
              autoFocus
              aria-label="筛选列表"
              placeholder="筛选…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setQuery(null)
              }}
            />
            <Button title="清空筛选" onClick={() => setQuery(null)}>
              <X />
            </Button>
          </div>
        ) : (
          <Button title="筛选列表" onClick={() => setQuery('')}>
            <Search />
          </Button>
        )}
        <Button
          title="刷新列表"
          disabled={!s.ready || printing || (tab === 'cluster' && !s.engine)}
          onClick={reload}
        >
          <RefreshCw className={printing ? 'spin' : ''} />
        </Button>
        <Button className="grow-btn" title={tall ? '还原面板' : '展开面板'} onClick={toggle}>
          {tall ? <ChevronDown /> : <ChevronUp />}
        </Button>
        <Button title="隐藏面板" onClick={close}>
          <X />
        </Button>
      </div>
      {tab === 'containers' && (
        <Rows
          empty={
            s.containerError ||
            (!containers.length
              ? hint || (s.busy ? '正在读取容器…' : !s.ready ? '等待 SSH 连接' : '暂无 Docker 容器')
              : '')
          }
        >
          <table className="containers">
            <thead>
              <tr>
                <th>容器名称</th>
                <th>状态</th>
                <th>CPU</th>
                <th>内存</th>
                <th>端口映射</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {containers.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button className="row object" onClick={() => choose(c)} title={c.image}>
                      <Logo image={c.image} />
                      <span>{c.name}</span>
                    </button>
                  </td>
                  <td>
                    <span
                      className={'row state-label ' + (c.state === 'running' ? 'mint' : 'muted')}
                      title={c.status}
                    >
                      <Status on={c.state === 'running'} />
                      {s.working === c.id ? '处理中' : (states[c.state] ?? c.state)}
                    </span>
                  </td>
                  <td>{c.state === 'running' && c.cpu != null ? c.cpu.toFixed(1) + '%' : '—'}</td>
                  <td>{c.state === 'running' && c.memory != null ? human(c.memory) : '—'}</td>
                  <td title={c.ports}>{c.ports || '—'}</td>
                  <td>{actions(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      )}
      {tab === 'processes' && (
        <Rows empty={s.metricsError || (!processes.length ? hint || '暂无进程数据' : '')}>
          <table>
            <thead>
              <tr>
                <th>进程名</th>
                <th>PID</th>
                <th>用户</th>
                <th>{sortBy('cpu')}</th>
                <th>{sortBy('memory')}</th>
                <th>容器</th>
              </tr>
            </thead>
            <tbody>
              {processes.map((p) => (
                <tr key={p.pid}>
                  <td>
                    <button className="object" onClick={() => select(p)}>
                      {p.name}
                    </button>
                  </td>
                  <td>{p.pid}</td>
                  <td>{p.user}</td>
                  <td>{p.cpu.toFixed(1)}%</td>
                  <td>{human(p.memory)}</td>
                  <td>
                    {related(p) ? (
                      <button className="link" onClick={() => choose(related(p))}>
                        {related(p)?.name}
                      </button>
                    ) : (
                      p.container || '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Rows>
      )}
      {tab === 'cluster' && <ClusterPanel s={s} />}
      {tab === 'files' && (
        <>
          <form
            className="breadcrumb row"
            onSubmit={(e) => {
              e.preventDefault()
              if (path) s.ls(path)
              setPath(undefined)
            }}
          >
            <Button title="返回上级" disabled={!s.ready || dir === '/'} onClick={() => s.ls(parent)}>
              <ArrowUpToLine />
            </Button>
            <input
              className="mono"
              aria-label="目录路径"
              disabled={!s.ready}
              value={path ?? dir}
              onChange={(e) => setPath(e.target.value)}
            />
            <button disabled={!s.ready}>{path ? '前往' : 'SFTP · 只读'}</button>
          </form>
          {s.fileError && <div className="notice">{s.fileError}</div>}
          <Rows empty={!files?.length ? hint || (s.listing ? '读取目录中…' : '目录为空') : ''}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: '35%' }}>名称</th>
                  <th>大小</th>
                  <th>权限</th>
                  <th style={{ width: '27%' }}>修改时间</th>
                </tr>
              </thead>
              <tbody>
                {files?.map((f) => {
                  const Icon = f.kind === 'file' ? FileText : f.kind === 'dir' ? Folder : Link2
                  const target = (dir === '/' ? '' : dir) + '/' + f.name
                  return (
                    <tr key={f.name}>
                      <td>
                        <button
                          disabled={!s.ready}
                          className="row object"
                          onClick={() => {
                            setPath(undefined)
                            if (f.kind === 'dir') s.ls(target)
                            else s.preview(target)
                          }}
                        >
                          <Icon size={15} className={f.kind === 'dir' ? 'blue' : 'muted'} />
                          <span>{f.name}</span>
                        </button>
                      </td>
                      <td>
                        {f.kind === 'dir'
                          ? '—'
                          : f.size > 1024
                            ? (f.size / 1024).toFixed(1) + ' KB'
                            : f.size + ' B'}
                      </td>
                      <td>{f.mode}</td>
                      <td>{new Date(f.mtime * 1000).toLocaleString('zh-CN', { hour12: false })}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </Rows>
        </>
      )}
      {process && (
        <Modal title={process.name + ' · PID ' + process.pid} close={() => select(undefined)}>
          <div className="content">
            <dl>
              <dt>系统用户</dt>
              <dd>{process.user}</dd>
              <dt>CPU</dt>
              <dd>{process.cpu.toFixed(1)}%</dd>
              <dt>内存</dt>
              <dd>{human(process.memory)}</dd>
              <dt>所属容器</dt>
              <dd>{related(process)?.name ?? process.container ?? '未发现'}</dd>
            </dl>
          </div>
          {related(process) && (
            <footer>
              <button
                className="secondary"
                disabled={!s.ready}
                onClick={() => {
                  s.preview(related(process)!)
                  select(undefined)
                }}
              >
                查看日志
              </button>
              <button
                className="secondary"
                disabled={!s.ready || related(process)?.state !== 'running'}
                onClick={() => {
                  s.split(related(process))
                  select(undefined)
                }}
              >
                进入终端
              </button>
              <button
                className="primary"
                onClick={() => {
                  choose(related(process))
                  select(undefined)
                }}
              >
                管理容器
                <ArrowUpRight size={15} />
              </button>
            </footer>
          )}
        </Modal>
      )}
      {choice && (
        <Modal
          title={verb ? labels[verb] + '容器' : choice.name}
          close={() => {
            choose(undefined)
            setVerb(undefined)
          }}
        >
          <div className="content">
            {verb ? (
              <>
                <p>
                  确定在 <strong>{s.host.name}</strong> 上{labels[verb]} <strong>{choice.name}</strong> 吗？
                </p>
                {verb !== 'start' && <p className="warn">该操作会中断容器内正在运行的服务。</p>}
                <code>
                  docker {verb} {choice.id}
                </code>
              </>
            ) : (
              <dl>
                <dt>主机</dt>
                <dd>{s.host.name}</dd>
                <dt>容器 ID</dt>
                <dd>{choice.id}</dd>
                <dt>镜像</dt>
                <dd>{choice.image}</dd>
                <dt>状态</dt>
                <dd>{choice.status}</dd>
                <dt>端口</dt>
                <dd>{choice.ports || '—'}</dd>
              </dl>
            )}
            {!verb && (
              <div className="row detail-actions">
                <button
                  className="secondary"
                  disabled={!s.ready}
                  onClick={() => {
                    s.preview(choice)
                    choose(undefined)
                  }}
                >
                  <ScrollText size={14} />
                  查看日志
                </button>
                <button
                  className="secondary"
                  disabled={!s.ready || choice.state !== 'running'}
                  onClick={() => {
                    s.split(choice)
                    choose(undefined)
                  }}
                >
                  <SquareTerminal size={14} />
                  进入终端
                </button>
              </div>
            )}
          </div>
          <footer>
            {verb ? (
              <>
                <button className="secondary" onClick={() => setVerb(undefined)}>
                  取消
                </button>
                <button
                  className={verb === 'start' ? 'primary' : 'danger'}
                  disabled={!s.ready || !!s.working}
                  onClick={() => {
                    s.action(choice, verb)
                    choose(undefined)
                    setVerb(undefined)
                  }}
                >
                  确认{labels[verb]}
                </button>
              </>
            ) : (
              (choice.state === 'running' ? (['stop', 'restart'] as const) : (['start'] as const)).map(
                (action) => (
                  <button
                    key={action}
                    disabled={!s.ready || !!s.working}
                    className={action === 'stop' ? 'secondary' : 'primary'}
                    onClick={() => setVerb(action)}
                  >
                    {action === 'start' ? (
                      <CirclePlay size={15} />
                    ) : action === 'stop' ? (
                      <Square size={14} />
                    ) : (
                      <RotateCw size={14} />
                    )}
                    {labels[action]}
                  </button>
                ),
              )
            )}
          </footer>
        </Modal>
      )}
    </section>
  )
}
