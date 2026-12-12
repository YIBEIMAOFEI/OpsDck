import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  Plus,
  Terminal,
  Server,
  PanelLeft,
  PanelRight,
  PanelBottom,
  Columns2,
  X,
  Settings,
  Search,
  Maximize,
  Minimize,
  Ellipsis,
  SquareTerminal,
  FlaskConical,
  ShieldCheck,
  CircleHelp,
  Copy,
  Clock3,
  Activity,
  LoaderCircle,
  PanelTopClose,
  ChartNoAxesColumn,
  Zap,
  LockKeyhole,
} from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import '@fontsource-variable/jetbrains-mono'
import './style.css'
import { Session, Pane } from './session'
import { examples } from './demo'
import { save, stored, snippets } from './model'
import type { Host, Auth } from './model'
import { Button, Modal, Status } from './ui'
import { Connect, SearchPanel, Welcome } from './dialogs'
import { Monitor } from './monitor'
import { Inspector } from './inspector'

const empty: Host = { id: '', name: '', host: '', username: 'root', port: 22, group: '' }
type Dialog = 'search' | 'settings' | 'help' | 'confirm' | Host | null
type Side = 'left' | 'right' | null
function Shell({
  s,
  p,
  i,
  selected,
  font,
}: {
  s: Session
  p: Pane
  i: number
  selected: boolean
  font: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const split = s.panes.length > 1
  useLayoutEffect(() => {
    const el = ref.current!
    p.term.options.fontSize = font
    if (!p.term.element) p.term.open(el)
    const fit = () => {
      if (el.clientWidth > 40 && el.clientHeight > 20) p.fit.fit()
    }
    fit()
    if (p.id === 'main') {
      s.onMounted?.()
      s.onMounted = undefined
      if (selected) s.showDemoTerminal()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [p, font, selected, split])
  useEffect(() => {
    if (selected && s.ready && !p.ended && !document.querySelector('dialog[open]')) p.term.focus()
  }, [selected, s.state, p])
  return (
    <div
      className={'pane ' + (selected ? 'focused' : '')}
      onPointerDown={() => {
        s.active = i
        s.update()
      }}
    >
      {split && (
        <div className="pane-label">
          <Terminal size={14} />
          {p.name}
          <span className="spacer" />
          <Button title="关闭分屏" onClick={() => s.unsplit(i)}>
            <X />
          </Button>
        </div>
      )}
      <div ref={ref} className="term" />
    </div>
  )
}

function App() {
  const [, update] = useReducer((x) => x + 1, 0)
  const [hosts, setHosts] = useState(() => stored<Host[]>('hosts', []))
  const [showDemo, setShowDemo] = useState(() => stored('demo', hosts.length === 0))
  const [sessions, setSessions] = useState<Session[]>([])
  const [session, setSession] = useState<Session>()
  const [dialog, openDialog] = useState<Dialog>(null)
  const [side, setSide] = useState<Side>(null)
  const [left, showLeft] = useState(true)
  const [right, showRight] = useState(true)
  const [panel, showPanel] = useState(true)
  const [tall, expand] = useState(false)
  const [max, focus] = useState(false)
  const [font, setFont] = useState(() => stored('font', 14))
  const [height, setHeight] = useState<number>()
  const [collapsed, collapse] = useState<string[]>([])
  const [quick, toggleQuick] = useState(true)
  const [message, notify] = useState('')
  const [pending, setPending] = useState<Session>()
  const [clock, setClock] = useState(new Date())
  const noticeTimer = useRef(0)
  const tabs = useRef<HTMLDivElement>(null)
  const s = session
  const servers = showDemo ? [...hosts, ...examples] : hosts
  const groups = [...new Set(servers.map((h) => h.group))]
  function toast(text: string) {
    notify(text)
    clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => notify(''), 3600)
  }
  function launch(h: Host, auth?: Auth, replace?: Session, background = false) {
    const next = new Session(h, update, toast)
    if (replace) replace.dispose()
    setSessions((old) => [...old.filter((x) => x !== replace), next])
    if (!background) setSession(next)
    setSide(null)
    openDialog(null)
    // Mount the PTY viewport first so the remote shell starts at the correct size.
    next.onMounted = () => {
      void next.connect(auth)
    }
  }
  function view(a: Session) {
    setSession(a)
    setSide(null)
    openDialog(null)
    a.pane.term.focus()
  }
  function select(h: Host) {
    const live = sessions.find((x) => x.host.id === h.id && x.state !== 'closed')
    if (live) view(live)
    else if (h.demo)
      launch(
        h,
        undefined,
        sessions.find((x) => x.host.id === h.id),
      )
    else openDialog(h)
  }
  function close(a: Session) {
    const rest = sessions.filter((x) => x !== a)
    a.dispose()
    setSessions(rest)
    if (a === s) {
      setSession(rest.at(-1))
      setSide(null)
    }
    openDialog(null)
    setPending(undefined)
  }
  function closeTab(a: Session) {
    if (a.ready && !a.host.demo) {
      setPending(a)
      openDialog('confirm')
    } else close(a)
  }
  function toggleDemo(checked: boolean) {
    save('demo', checked)
    setShowDemo(checked)
    if (!checked) {
      sessions.filter((x) => x.host.demo).forEach((x) => x.dispose())
      const real = sessions.filter((x) => !x.host.demo)
      setSessions(real)
      if (s?.host.demo) setSession(real.at(-1))
    } else if (!s) launch(examples[0])
  }
  function storeHosts(items: Host[]) {
    setHosts(items)
    if (!save('hosts', items)) toast('浏览器存储不可用，已临时保存到本次会话')
  }
  function connect(h: Host, auth?: Auth) {
    const live = sessions.find((x) => x.host.id === h.id)
    const next = hosts.some((item) => item.id === h.id)
      ? hosts.map((item) => (item.id === h.id ? h : item))
      : [...hosts, h]
    storeHosts(next)
    openDialog(null)
    setSide(null)
    if (hosts.length === 0 && showDemo) toggleDemo(false)
    if (auth) launch(h, auth, live)
    else toast('连接已保存')
  }
  function insert(text: string) {
    if (!s?.ready || s.pane.ended) return toast('请先连接主机')
    openDialog(null)
    setSide(null)
    s.pane.term.paste(text)
    s.pane.term.focus()
  }
  function resize(e: ReactPointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId)
    expand(false)
  }
  function changeHeight(e: ReactPointerEvent) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const area = e.currentTarget.parentElement!.getBoundingClientRect()
    setHeight(Math.min(72, Math.max(20, ((area.bottom - e.clientY) * 100) / area.height)))
  }
  useEffect(() => {
    if (showDemo) {
      launch(examples[0])
      launch(examples[1], undefined, undefined, true)
    }
    const t = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    tabs.current?.querySelector('.selected')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [s])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        setSide(null)
        focus(false)
      }
      if (e.ctrlKey || e.metaKey) {
        if (!['k', ','].includes(e.key.toLowerCase())) return
        e.preventDefault()
        if (!document.querySelector('dialog[open]')) openDialog(e.key === ',' ? 'settings' : 'search')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (sessions.some((x) => x.ready && !x.host.demo)) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [sessions])
  // A modal makes the terminal inert. Restore its focus only after React removes the dialog.
  useLayoutEffect(() => {
    if (!dialog && !side && s?.ready && !s.viewer && !document.querySelector('dialog[open]'))
      s.pane.term.focus()
  }, [dialog, s, side, s?.state, s?.viewer])
  const closeDialog = () => openDialog(null)
  const newHost = () => openDialog(empty)
  const showMonitor = Boolean(s && ((right && !max) || side === 'right'))
  const overlay = side !== null
  const needsTrust = sessions.find((x) => x.state === 'verify')
  const connected = sessions.filter((x) => x.ready).length

  return (
    <div className={'app' + (max ? ' maximize' : '')}>
      <header>
        <div className="brand">
          <img src="/mark.svg" alt="" width="30" />
          <span>OpsDck</span>
        </div>
        <button title="新建连接" className="primary new" onClick={newHost}>
          <Plus size={16} />
          <span>新建连接</span>
        </button>
        <button className="search" onClick={() => openDialog('search')}>
          <Search size={15} />
          <span>搜索主机或命令</span>
          <kbd>Ctrl K</kbd>
        </button>
        <span className="spacer" />
        {s?.host.demo && (
          <button className="demo" title="演示环境 · 切换至我的主机" onClick={() => openDialog('settings')}>
            <FlaskConical size={14} />
            <span>
              演示<span className="longer">环境</span>
            </span>
          </button>
        )}
        <div className="layout-buttons">
          <Button
            title="主机侧栏"
            className={left && !max ? 'enabled' : ''}
            onClick={() => {
              if (window.innerWidth <= 900) setSide(side === 'left' ? null : 'left')
              else {
                showLeft(max || !left)
                focus(false)
              }
            }}
          >
            <PanelLeft />
          </Button>
          <Button
            title="底部面板"
            disabled={!s}
            className={panel && !max ? 'enabled' : ''}
            onClick={() => {
              showPanel(max || !panel)
              focus(false)
            }}
          >
            <PanelBottom />
          </Button>
          <Button
            title="监控侧栏"
            disabled={!s}
            className={showMonitor ? 'enabled' : ''}
            onClick={() => {
              if (window.innerWidth <= 1120) setSide(side === 'right' ? null : 'right')
              else {
                showRight(max || !right)
                focus(false)
              }
            }}
          >
            <PanelRight />
          </Button>
        </div>
        <span className="separator" />
        <Button title="工作台设置" onClick={() => openDialog('settings')}>
          <Settings />
        </Button>
      </header>
      <main>
        {overlay && <button className="scrim" aria-label="关闭侧栏" onClick={() => setSide(null)} />}
        {((left && !max) || side === 'left') && (
          <aside className={'sidebar ' + (side === 'left' ? 'overlay' : '')}>
            <div className="strip">
              <strong>主机列表</strong>
              <span className="spacer" />
              <Button title="查找主机" onClick={() => openDialog('search')}>
                <Search />
              </Button>
              <Button title="添加主机" onClick={newHost}>
                <Plus />
              </Button>
              <Button className="only-small" title="关闭主机列表" onClick={() => setSide(null)}>
                <X />
              </Button>
            </div>
            <div className="groups">
              {groups.map((g) => {
                const items = servers.filter((h) => h.group === g)
                const folded = collapsed.includes(g)
                return (
                  <div className="group" key={g}>
                    <button
                      className="group-label"
                      aria-expanded={!folded}
                      onClick={() => collapse(folded ? collapsed.filter((x) => x !== g) : [...collapsed, g])}
                    >
                      {folded ? <ChevronRight /> : <ChevronDown />}
                      {folded ? <Folder /> : <FolderOpen />}
                      <span>{g}</span>
                      <small>{items.length}</small>
                    </button>
                    {!folded &&
                      items.map((h) => {
                        const live = sessions.some((x) => x.host.id === h.id && x.ready)
                        return (
                          <div key={h.id} className={'host ' + (s?.host.id === h.id ? 'active' : '')}>
                            <button
                              title={h.username + '@' + h.host + ':' + h.port}
                              className="host-select"
                              onClick={() => select(h)}
                            >
                              <Server size={17} />
                              <span>
                                {h.name}
                                <small>{h.host}</small>
                              </span>
                              <Status on={live} />
                            </button>
                            {!h.demo && (
                              <Button
                                title={'编辑 ' + h.name}
                                className="edit"
                                onClick={() => {
                                  if (sessions.some((x) => x.host.id === h.id && x.state !== 'closed')) {
                                    toast('请先关闭该主机的 SSH 会话，再修改连接信息')
                                  } else openDialog(h)
                                }}
                              >
                                <Ellipsis />
                              </Button>
                            )}
                          </div>
                        )
                      })}
                  </div>
                )
              })}
              {!groups.length && (
                <button className="add" onClick={newHost}>
                  <Plus size={15} />
                  添加主机
                </button>
              )}
            </div>
            <div className="quick">
              <button aria-expanded={quick} className="strip" onClick={() => toggleQuick(!quick)}>
                <Zap size={15} />
                <strong>常用命令</strong>
                <span className="spacer" />
                {quick ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {quick && (
                <div className="commands">
                  {snippets.slice(0, 4).map(([name, cmd]) => (
                    <button key={cmd} title={'填入 ' + cmd} onClick={() => insert(cmd)}>
                      <Terminal size={15} />
                      {name}
                      <span className="spacer" />
                      <span className="mono">{cmd.split(' |')[0].split(' --')[0]}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
        <div className="workspace">
          {!s ? (
            <Welcome
              newHost={newHost}
              demo={() => {
                if (!showDemo) toggleDemo(true)
                else launch(examples[0])
              }}
            />
          ) : (
            <>
              <div className="strip tabbar">
                <div className="session-tabs" ref={tabs}>
                  {sessions.map((a, i) => (
                    <div key={a.host.id + i} className={'session-tab ' + (a === s ? 'selected' : '')}>
                      <button
                        title={a.host.username + '@' + a.host.host}
                        className="tab-select"
                        onClick={() => view(a)}
                      >
                        <Status on={a.ready} />
                        <span>{a.host.name}</span>
                      </button>
                      <Button title={'关闭 ' + a.host.name} onClick={() => closeTab(a)}>
                        <X />
                      </Button>
                    </div>
                  ))}
                </div>
                <Button title="打开会话" onClick={() => openDialog('search')}>
                  <Plus />
                </Button>
                <span className="spacer" />
                <Button title="分屏终端" disabled={!s.ready || s.panes.length > 1} onClick={() => s.split()}>
                  <Columns2 />
                </Button>
                <Button
                  title={max ? '退出专注模式' : '专注模式'}
                  onClick={() => {
                    focus(!max)
                    setSide(null)
                  }}
                >
                  {max ? <Minimize /> : <Maximize />}
                </Button>
              </div>
              <div className="terminals">
                {sessions.map((a) => (
                  <div className="session" key={a.id} style={{ display: s === a ? 'flex' : 'none' }}>
                    {a.panes.map((p, i) => (
                      <Shell
                        key={p.id}
                        s={a}
                        p={p}
                        i={i}
                        selected={s === a && a.active === i}
                        font={Math.max(10, font - (window.innerWidth < 650 ? 2 : 0))}
                      />
                    ))}
                    {!a.ready && (
                      <div className="connection-state">
                        {a.state === 'closed' ? (
                          <>
                            <span>{a.error}</span>
                            <button className="secondary" onClick={() => select(a.host)}>
                              重新连接
                            </button>
                          </>
                        ) : (
                          <>
                            <LoaderCircle className="spin" size={17} />
                            正在连接 {a.host.host}
                            <button className="link" onClick={() => close(a)}>
                              取消
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {panel && !max && (
                <>
                  <div
                    role="separator"
                    aria-label="调整面板高度"
                    className="resizer"
                    onPointerDown={resize}
                    onPointerMove={changeHeight}
                    onDoubleClick={() => {
                      setHeight(undefined)
                      expand(false)
                    }}
                  />
                  <div
                    className="bottom"
                    style={{ height: tall ? '70%' : height ? height + '%' : undefined }}
                  >
                    <Inspector
                      s={s}
                      key={s.id}
                      close={() => showPanel(false)}
                      tall={tall}
                      toggle={() => expand(!tall)}
                    />
                  </div>
                </>
              )}
            </>
          )}
        </div>
        {showMonitor && s && (
          <aside className={'monitor ' + (side === 'right' ? 'overlay' : '')}>
            <Monitor
              key={s.id}
              s={s}
              close={() => setSide(null)}
              rank={(field) => {
                s.rank = field
                focus(false)
                setSide(null)
                showPanel(true)
                update()
              }}
            />
          </aside>
        )}
      </main>
      <div className="statusbar">
        <Status on={!!s?.ready} />
        <span>{s?.ready ? '已连接' : s?.state === 'closed' ? '已断开' : s ? '连接中' : '未连接'}</span>
        {s && (
          <>
            <span className="separator" />
            <span className="mono address">
              {s.host.username}@{s.host.host}:{s.host.port}
            </span>
          </>
        )}
        <span className="desktop-inline">
          <span className="separator" />
          <SquareTerminal />
          {connected} 个会话
        </span>
        <span className="spacer" />
        {s && (
          <>
            <span className="desktop-inline">
              <LockKeyhole />
              {s.host.demo ? '模拟终端' : 'SSH-2'}
            </span>
            <span className="separator" />
            <span className="mono desktop-inline">xterm-256color</span>
            <span className="mono">
              {s.pane.term.cols} × {s.pane.term.rows}
            </span>
            <span className="separator" />
            <span className="mono">UTF-8</span>
          </>
        )}
        <span className="desktop-inline">
          <span className="separator" />
          <Clock3 />
          <span className="mono">{clock.toLocaleTimeString('zh-CN', { hour12: false })}</span>
        </span>
      </div>
      {dialog && typeof dialog === 'object' && (
        <Connect
          initial={dialog}
          hostList={hosts}
          close={closeDialog}
          submit={connect}
          remove={() => {
            storeHosts(hosts.filter((h) => h.id !== dialog.id))
            const a = sessions.find((a) => a.host.id === dialog.id)
            if (a) close(a)
            closeDialog()
          }}
        />
      )}
      {dialog === 'search' && (
        <SearchPanel
          hosts={servers}
          close={closeDialog}
          open={select}
          create={newHost}
          s={s}
          insert={insert}
        />
      )}
      {dialog === 'settings' && (
        <Modal title="工作台设置" close={closeDialog}>
          <div className="content preferences">
            <label>
              <Terminal size={17} />
              终端字号
              <span className="spacer" />
              <select
                value={font}
                onChange={(e) => {
                  setFont(+e.target.value)
                  save('font', +e.target.value)
                }}
              >
                {[12, 13, 14, 15, 16, 18, 20].map((n) => (
                  <option key={n} value={n}>
                    {n} px
                  </option>
                ))}
              </select>
            </label>
            <label>
              <FlaskConical size={17} />
              显示演示主机
              <span className="spacer" />
              <input type="checkbox" checked={showDemo} onChange={(e) => toggleDemo(e.target.checked)} />
            </label>
            <p className="muted">
              演示主机在浏览器里模拟运行，所有数据和操作都与真实服务器隔离。关闭后会结束演示会话。
            </p>
            <button
              onClick={() => {
                showLeft(true)
                showRight(true)
                showPanel(true)
                expand(false)
                setHeight(undefined)
                focus(false)
                closeDialog()
              }}
            >
              <PanelTopClose size={16} />
              恢复默认布局
            </button>
            <button onClick={() => openDialog('help')}>
              <CircleHelp size={16} />
              使用帮助
              <ChevronRight size={14} />
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'help' && (
        <Modal title="使用帮助" close={closeDialog}>
          <div className="content help">
            <p>
              <SquareTerminal /> 在「新建连接」中添加 SSH
              主机，首次连接请与服务器管理员核对主机指纹。浏览器刷新将断开当前会话。
            </p>
            <p>
              <ChartNoAxesColumn /> 可视化采样支持 Linux。通过 SSH 读取主机信息，Docker 面板需要远端账号有
              Docker 权限。
            </p>
            <p>
              <Activity /> 点击 CPU 或内存查看进程。列表合并两项排行各自的前 50 个进程，每个逻辑核为
              100%。磁盘显示根分区，网络为接口汇总。
            </p>
            <p>
              <Zap /> 按 Ctrl K 快速切换主机或填入常用命令。演示终端输入 help 可查看支持的命令。
            </p>
          </div>
        </Modal>
      )}
      {dialog === 'confirm' && pending && (
        <Modal title="关闭会话" close={closeDialog}>
          <div className="content">
            断开与 {pending.host.name} 的 SSH 连接？该主机的所有分屏终端将一起关闭。
          </div>
          <footer>
            <button className="secondary" onClick={closeDialog}>
              取消
            </button>
            <button className="danger" onClick={() => close(pending)}>
              断开连接
            </button>
          </footer>
        </Modal>
      )}
      {s?.viewer && (
        <Modal
          wide
          title={s.viewer.title}
          close={() => {
            s.viewer = undefined
            update()
          }}
        >
          <pre>
            {s.viewer.error || (s.viewer.data === undefined ? '读取中…' : s.viewer.data || '暂无内容')}
          </pre>
          <footer>
            <Button
              title="复制内容"
              disabled={!s.viewer.data}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(s.viewer?.data ?? '')
                  toast('已复制')
                } catch {
                  toast('无法访问剪贴板')
                }
              }}
            >
              <Copy />
            </Button>
            <span className="spacer" />
            {s.viewer.id && (
              <button
                className="secondary"
                disabled={!s.ready}
                onClick={() => {
                  const target = s.containers?.find((c) => c.id === s.viewer?.id)
                  if (target) s.preview(target)
                  else toast('该容器已从列表移除')
                }}
              >
                刷新日志
              </button>
            )}
            <button
              className="primary"
              onClick={() => {
                s.viewer = undefined
                update()
              }}
            >
              完成
            </button>
          </footer>
        </Modal>
      )}
      {needsTrust && (
        <Modal title="验证 SSH 主机指纹" close={() => close(needsTrust)}>
          <div className="content">
            <p>
              <ShieldCheck size={17} /> 首次连接 {needsTrust.host.host}:{needsTrust.host.port}
            </p>
            <code>{needsTrust.fingerprint}</code>
            <p>请通过可信渠道核对指纹。确认后，本机浏览器将记住此主机密钥。</p>
          </div>
          <footer>
            <button className="secondary" onClick={() => close(needsTrust)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                needsTrust.state = 'connecting'
                needsTrust.send({ type: 'trust', accept: true })
                update()
              }}
            >
              信任并连接
            </button>
          </footer>
        </Modal>
      )}
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
    </div>
  )
}

void document.fonts
  .load('14px "JetBrains Mono Variable"')
  .catch(() => {})
  .then(() => {
    createRoot(document.getElementById('root')!).render(<App />)
  })
