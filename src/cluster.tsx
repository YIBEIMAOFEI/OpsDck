import { useState } from 'react'
import { siKubernetes, siDocker } from 'simple-icons'
import { State } from './ui'
import type { Session } from './session'

export function ClusterPanel({ s }: { s: Session }) {
  const [view, setView] = useState<'nodes' | 'workloads'>('nodes')
  const data = s.cluster
  const engines = (
    <div className="row engines">
      {(
        [
          ['k8s', 'Kubernetes / K3s', siKubernetes],
          ['swarm', 'Docker Swarm', siDocker],
        ] as const
      ).map(([key, name, icon]) => (
        <button
          className={s.engine === key ? 'current' : ''}
          key={key}
          disabled={!s.ready || s.checking}
          onClick={() => {
            setView('nodes')
            s.inspect(key)
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill={key === 'k8s' ? '#608ff6' : '#53b7ff'}>
            <path d={icon.path} />
          </svg>
          {name}
        </button>
      ))}
    </div>
  )
  if (!s.engine)
    return (
      <State>
        <div className="cluster-welcome">
          {engines}
          <p>通过当前 SSH 账号查看远端默认集群。仅读取节点和工作负载，不安装组件。</p>
        </div>
      </State>
    )
  return (
    <>
      <div className="cluster-nav">
        {engines}
        <span className="spacer" />
        {data && (
          <>
            <span className="cluster-name" title={data.name}>
              {data.name}
            </span>
            <button className={view === 'nodes' ? 'blue' : ''} onClick={() => setView('nodes')}>
              节点 {data.nodes.length}
            </button>
            <button className={view === 'workloads' ? 'blue' : ''} onClick={() => setView('workloads')}>
              工作负载 {data.workloads.length}
            </button>
          </>
        )}
      </div>
      {s.checking || s.clusterError || !data ? (
        <State>{s.clusterError || (s.checking ? '正在读取集群…' : '未连接')}</State>
      ) : !data[view].length ? (
        <State>{view === 'nodes' ? '未发现节点' : '未发现工作负载'}</State>
      ) : (
        <div className="table-wrap">
          {view === 'nodes' ? (
            <table>
              <thead>
                <tr>
                  <th>节点名称</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>版本</th>
                </tr>
              </thead>
              <tbody>
                {data.nodes.map((n) => (
                  <tr key={n.name}>
                    <td title={n.name}>{n.name}</td>
                    <td>{n.role}</td>
                    <td className={n.status === 'Ready' ? 'mint' : 'warn'}>{n.status}</td>
                    <td title={n.version}>{n.version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  {s.engine === 'k8s' && <th>命名空间</th>}
                  <th>类型</th>
                  <th>就绪 / 期望</th>
                  <th>镜像</th>
                </tr>
              </thead>
              <tbody>
                {data.workloads.map((w) => (
                  <tr key={[w.kind, w.name, w.namespace].join('/')}>
                    <td title={w.name}>{w.name}</td>
                    {s.engine === 'k8s' && <td>{w.namespace || '—'}</td>}
                    <td>{w.kind}</td>
                    <td className={w.ready === w.desired ? 'mint' : 'warn'}>
                      {w.ready} / {w.desired}
                    </td>
                    <td title={w.image}>{w.image}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  )
}
