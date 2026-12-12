import {
  Activity,
  Cpu,
  MemoryStick,
  HardDrive,
  Network,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Clock3,
  Server,
  Pause,
  Play,
  X,
} from 'lucide-react'
import { useId, useState } from 'react'
import { Button, State } from './ui'
import type { Session } from './session'
import { duration, human, rate } from './model'

function Graph({
  series,
  colors,
  limit,
  times,
  format,
}: {
  series: number[][]
  colors: string[]
  limit: number
  times: number[]
  format: (v: number) => string
}) {
  const id = useId().replace(/:/g, '')
  const [index, hover] = useState(-1)
  const count = series[0].length
  const x = (index + 48 - count) / 47
  const active = index >= 0 && index < count
  const max = Math.max(...series.flat(), limit)
  const path = (values: number[]) =>
    values
      .map(
        (n, i) =>
          (i === 0 ? 'M' : 'L') +
          (300 - ((values.length - i - 1) * 300) / 47).toFixed(2) +
          ' ' +
          (75 - (n / max) * 70).toFixed(1),
      )
      .join(' ')
  return (
    <div
      className="graph-area"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        const i = Math.round(((e.clientX - r.left) / r.width) * 47) - 48 + count
        hover(Math.min(i, count - 1))
      }}
      onPointerLeave={() => hover(-1)}
    >
      {active && (
        <div className="sample-tip" style={{ left: Math.min(0.72, Math.max(0.28, x)) * 100 + '%' }}>
          <time>{new Date(times[index]).toLocaleTimeString('zh-CN', { hour12: false })}</time>
          {series.map((values, k) => (
            <span key={k} style={{ color: colors[k] }}>
              {series.length > 1 ? (k ? '↓ ' : '↑ ') : ''}
              {format(values[index])}
            </span>
          ))}
        </div>
      )}
      <svg className="graph" viewBox="0 0 300 78" preserveAspectRatio="none" aria-hidden>
        <defs>
          {colors.map((color, i) => (
            <linearGradient key={color} id={id + i} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity=".36" />
              <stop offset="100%" stopColor={color} stopOpacity=".025" />
            </linearGradient>
          ))}
        </defs>
        {[6, 29, 52, 75].map((y) => (
          <path
            key={y}
            d={'M0 ' + y + 'h300'}
            stroke="var(--grid)"
            strokeDasharray="3 4"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {series.map((values, i) => (
          <g key={colors[i]}>
            <path
              d={path(values) + ' L300 78 H' + (300 - ((values.length - 1) * 300) / 47) + ' Z'}
              fill={'url(#' + id + i + ')'}
            />
            <path
              d={path(values)}
              fill="none"
              stroke={colors[i]}
              strokeWidth="1.7"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            {values.length === 1 && (
              <circle cx="299" cy={75 - (values[0] / max) * 70} r="2.5" fill={colors[i]} />
            )}
          </g>
        ))}
        {active && (
          <path
            d={'M' + x * 300 + ' 0v78'}
            stroke="#b3c1d4"
            strokeWidth="1"
            opacity=".65"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  )
}

export function Monitor({
  s,
  close,
  rank,
}: {
  s: Session
  close: () => void
  rank: (field: 'cpu' | 'memory') => void
}) {
  const m = s.metrics
  const h = s.history
  const memory = m ? (m.memoryUsed / m.memoryTotal) * 100 : 0
  const disk = m ? (m.diskUsed / m.diskTotal) * 100 : 0
  return (
    <>
      <div className="strip monitor-title">
        <Activity size={16} />
        <strong>实时监控</strong>
        <span className="spacer" />
        {s.interval > 0 && (
          <label className="interval">
            {s.interval}s<ChevronDown size={12} />
            <select
              disabled={!s.ready}
              aria-label="采样间隔"
              value={s.interval}
              onChange={(e) => s.setInterval(+e.target.value)}
            >
              {[3, 5, 10].map((x) => (
                <option key={x} value={x}>
                  每 {x} 秒
                </option>
              ))}
            </select>
          </label>
        )}
        <Button
          title={s.interval ? '暂停采样' : '继续采样'}
          disabled={!s.ready}
          onClick={() => s.setInterval(s.interval ? 0 : 3)}
        >
          {s.interval ? <Pause /> : <Play />}
        </Button>
        <Button className="on-narrow" title="关闭监控" onClick={close}>
          <X />
        </Button>
      </div>
      {!m ? (
        <State>{s.metricsError || (s.ready ? '正在读取主机指标…' : '等待 SSH 连接')}</State>
      ) : (
        <div className="monitor-scroll">
          {(!s.ready || s.metricsError || !s.interval) && (
            <div className="notice">
              {!s.ready ? '已断开 · 最后一次采样' : s.metricsError || '采样已暂停'}
            </div>
          )}
          <section className="stat-section">
            <button className="stat-head" title="按 CPU 占用查看进程" onClick={() => rank('cpu')}>
              <Cpu />
              CPU <span className="subval">{m.cores} 核</span>
              <b className="blue">
                {m.cpu.toFixed(1)}
                <small>%</small>
              </b>
            </button>
            <Graph
              colors={['#609aff']}
              series={[h.map((p) => p.cpu)]}
              times={s.times}
              format={(v) => v.toFixed(1) + '%'}
              limit={50}
            />
          </section>
          <section className="stat-section">
            <button className="stat-head" title="按内存占用查看进程" onClick={() => rank('memory')}>
              <MemoryStick />
              内存
              <b className="mint">
                {memory.toFixed(1)}
                <small>%</small>
              </b>
            </button>
            <div className="mono caption">
              {human(m.memoryUsed)} <span>/ {human(m.memoryTotal)}</span>
            </div>
            <Graph
              colors={['#35d6ad']}
              series={[h.map((p) => (p.memoryUsed / p.memoryTotal) * 100)]}
              times={s.times}
              format={(v) => v.toFixed(1) + '%'}
              limit={80}
            />
          </section>
          <section className="stat-section">
            <div className="stat-head">
              <Network />
              网络流量
            </div>
            <div className="net-values mono">
              <span>
                <ArrowDown size={14} />
                {rate(m.rx)}
              </span>
              <span>
                <ArrowUp size={14} />
                {rate(m.tx)}
              </span>
            </div>
            <Graph
              colors={['#a28bff', '#4ab5f5']}
              series={[h.map((p) => p.tx), h.map((p) => p.rx)]}
              times={s.times}
              format={rate}
              limit={1024}
            />
          </section>
          <section className="stat-section disk">
            <div className="stat-head">
              <HardDrive />
              磁盘 <span className="subval mono">/</span>
              <b>
                {disk.toFixed(1)}
                <small>%</small>
              </b>
            </div>
            <div className="disk-bar">
              <i style={{ width: Math.min(100, disk) + '%' }} />
            </div>
            <div className="caption mono">
              {human(m.diskUsed)} <span>/ {human(m.diskTotal)}</span>
            </div>
          </section>
          <section className="info">
            <div className="stat-head">
              <Server />
              系统信息
            </div>
            <dl>
              <dt>系统</dt>
              <dd>{m.os}</dd>
              <dt>主机名</dt>
              <dd>{m.hostname || s.host.name}</dd>
              <dt>
                <Clock3 size={13} />
                运行时间
              </dt>
              <dd>{duration(m.uptime)}</dd>
            </dl>
          </section>
        </div>
      )}
    </>
  )
}
