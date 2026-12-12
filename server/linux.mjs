// Read procfs over one SSH channel. Process names are untrusted and may contain
// spaces or parentheses. Only transmit comm, never arguments or environment.
const collector = String.raw`
export LC_ALL=C
collect() {
  awk -v warm="$1" '
  function process(path,  row, root, pid, name, fields, uid, rss, user, id, parts, n, j) {
    if ((getline row < path) <= 0) { close(path); return }
    close(path)
    if (!match(row, /^[0-9]+ \(.*\) /)) return
    pid = row + 0
    name = substr(row, index(row, "(") + 1, RLENGTH - index(row, "(") - 2)
    gsub(/[[:cntrl:]]/, " ", name)
    # After stripping pid and comm, utime/stime are 12/13 and starttime is 20.
    if (split(substr(row, RLENGTH + 1), fields) < 20) return
    if (!warm) {
      root = "/proc/" pid "/"
      path = root "status"
      while ((getline row < path) > 0) {
        if (row ~ /^Uid:/) { split(row, parts); uid = parts[3] }
        if (row ~ /^VmRSS:/) { split(row, parts); rss = parts[2]; break }
      }
      close(path)
      if (uid == "") return
      user = uid in users ? users[uid] : uid
      path = root "cgroup"
      while (!id && (getline row < path) > 0) {
        n = split(row, parts, /[^0-9a-f]/)
        for (j=1; j<=n; j++)
          if (length(parts[j]) == 64) id = substr(parts[j], 1, 12)
      }
      close(path)
    }
    printf "P\t%d\t%s\t%.0f\t%s\t%.0f\t%s\t%s\n", pid, fields[20], fields[12]+fields[13], user, rss, id, name
  }
  BEGIN {
    OFS = "\t"
    if ((getline < "/proc/uptime") <= 0) exit 1
    print "T", $1
    while ((getline < "/proc/stat") > 0) {
      if ($1 == "cpu") {
        # Guest times are already counted in user and nice.
        total = $2+$3+$4+$5+$6+$7+$8+$9
        idle = $5+$6
      } else if ($1 ~ /^cpu[0-9]+$/) cores++
      else break
    }
    printf "C\t%.0f\t%.0f\t%d\n", total, idle, cores
    while ((getline < "/proc/net/dev") > 0) {
      if ($1 !~ /:$/ || $1 ~ /^(lo:|veth|docker[0-9]|br-)/) continue
      print "N", $1, $2, $10
    }
    if (!warm) {
      while ((getline < "/proc/meminfo") > 0) mem[$1]=$2
      free = "MemAvailable:" in mem ? mem["MemAvailable:"] : mem["MemFree:"]+mem["Buffers:"]+mem["Cached:"]
      printf "M\t%.0f\t%.0f\n", mem["MemTotal:"], free
      if ((getline < "/proc/sys/kernel/hostname") > 0) print "H", $0
      while ((getline < "/etc/os-release") > 0)
        if (sub(/^PRETTY_NAME=/, "")) { print "O", $0; break }
      while ((getline < "/etc/passwd") > 0) {
        split($0, a, ":")
        users[a[3]] = a[1]
      }
    }
    for (i=1; i<ARGC; i++) process(ARGV[i])
    exit
  }' /proc/[0-9]*/stat
}
`

function parseSample(raw) {
  const readings = []
  let current
  for (const line of raw.split(/\r?\n/)) {
    const [kind, ...v] = line.split('\t')
    if (kind === 'T') {
      current = { uptime: +v[0], net: new Map(), tasks: new Map() }
      readings.push(current)
    }
    if (!current) continue
    switch (kind) {
      case 'C':
        ;[current.total, current.idle, current.cores] = v.map(Number)
        break
      case 'N':
        current.net.set(v[0], [+v[1], +v[2]])
        break
      case 'M':
        ;[current.memoryTotal, current.available] = v.map((k) => k / 1024)
        break
      case 'D':
        ;[current.diskTotal, current.diskUsed] = v.map((k) => k / 1024)
        break
      case 'H':
        current.hostname = v[0]
        break
      case 'O':
        current.os = v[0].replace(/^(['"])(.*)\1$/, '$2')
        break
      case 'P': {
        const [pid, start, ticks, user, rss, container, name] = v
        if (+pid > 0 && name && Number.isFinite(+ticks) && Number.isFinite(+rss)) {
          current.tasks.set(`${pid}:${start}`, {
            pid: +pid,
            ticks: +ticks,
            user,
            name,
            memory: +rss / 1024,
            ...(container && { container }),
          })
        }
      }
    }
  }
  if (!(
    current?.total > 0 &&
    current.cores > 0 &&
    current.memoryTotal > 0 &&
    current.diskTotal > 0 &&
    current.uptime >= 0 &&
    current.idle >= 0 &&
    current.available >= 0 &&
    current.diskUsed >= 0
  )) {
    throw new Error('无法读取 Linux 指标，请检查 /proc、awk 和 df 是否可用')
  }
  return readings
}

function snapshot(now, before) {
  const { uptime, cores, os, hostname, memoryTotal, available, diskUsed, diskTotal } = now
  const seconds = uptime - before.uptime
  const ticks = now.total - before.total
  const valid = seconds > 0 && ticks > 0 && now.idle >= before.idle
  const cpu = valid ? Math.max(0, 100 * (1 - (now.idle - before.idle) / ticks)) : 0
  const rates = [0, 0]
  if (valid) {
    for (const [nic, bytes] of now.net) {
      const last = before.net.get(nic)
      if (!last) continue
      for (let i = 0; i < 2; i++) {
        if (bytes[i] >= last[i]) rates[i] += (bytes[i] - last[i]) / seconds
      }
    }
  }
  const processes = []
  for (const [key, { ticks: used, ...p }] of now.tasks) {
    const old = before.tasks.get(key)
    // Like top, a fully occupied logical CPU is 100% for a process.
    p.cpu = valid && old ? (100 * cores * Math.max(0, used - old.ticks)) / ticks : 0
    processes.push(p)
  }
  // Include idle but memory-heavy processes even on hosts with many active workers.
  const byMemory = [...processes].sort((a, b) => b.memory - a.memory || a.pid - b.pid)
  processes.sort((a, b) => b.cpu - a.cpu || b.memory - a.memory || a.pid - b.pid)
  const selected = new Set([...processes.slice(0, 50), ...byMemory.slice(0, 50)])
  return {
    cpu,
    cores,
    uptime,
    os: os || 'Linux',
    hostname: hostname || '',
    memoryTotal,
    memoryUsed: Math.max(0, memoryTotal - available),
    diskTotal,
    diskUsed,
    rx: rates[0],
    tx: rates[1],
    processes: processes.filter((p) => selected.has(p)),
  }
}

function checkId(id) {
  if (typeof id !== 'string' || !/^(?:[0-9a-f]{12}|[0-9a-f]{64})$/.test(id)) {
    throw new Error('无效的 Docker 容器 ID')
  }
}

function dockerError(error) {
  const message = String(error.stderr || error.stdout || error.message || '').trim()
  if (error.code === 127 || /docker: (?:command )?not found/i.test(message)) {
    return new Error('未找到 Docker，请确认远程主机已安装 Docker CLI')
  }
  if (/permission denied|access denied/i.test(message)) return new Error('当前 SSH 用户无权访问 Docker')
  if (/cannot connect|is the docker daemon running|connection refused/i.test(message)) {
    return new Error('无法连接 Docker，请检查 Docker 服务是否运行')
  }
  return new Error(`Docker 操作失败，${message.slice(0, 300) || '请检查远程 Docker 服务'}`)
}

const toMiB = { B: 1 / 1024 ** 2, KIB: 1 / 1024, MIB: 1, GIB: 1024, TIB: 1024 ** 2 }

function parseContainers(output) {
  const list = new Map()
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      throw new Error('无法解析 Docker 返回的容器信息')
    }
    const id = row.ID
    checkId(id)
    if ('CPUPerc' in row) {
      const item = list.get(id)
      if (!item) continue
      const cpu = parseFloat(row.CPUPerc)
      if (Number.isFinite(cpu)) item.cpu = cpu
      const match = /^(\d+(?:\.\d+)?)\s*((?:[KMGT]i)?B)\b/i.exec(row.MemUsage)
      if (match) item.memory = +match[1] * toMiB[match[2].toUpperCase()]
    } else {
      list.set(id, {
        id,
        name: row.Names,
        image: row.Image,
        state: row.State,
        status: row.Status,
        ports: row.Ports || '',
      })
    }
  }
  return Array.from(list.values())
}

export function createLinux(exec) {
  let previous, pending
  async function read() {
    const warmup = previous ? '' : 'collect 1 || exit 1\nsleep 0.25 || sleep 1\n'
    const raw = await exec(
      collector +
        warmup +
        String.raw`collect 0 || exit 1
df -Pk / | awk 'END {printf "D\t%s\t%s\n", $2, $3}'`,
    )
    const readings = parseSample(raw)
    const now = readings.at(-1)
    const result = snapshot(now, previous || readings[0])
    previous = now
    return result
  }
  async function docker(command, timeout) {
    try {
      return await exec(command, timeout)
    } catch (error) {
      throw dockerError(error)
    }
  }
  return {
    sample() {
      pending ??= read().finally(() => {
        pending = undefined
      })
      return pending
    },
    async containers() {
      // Stats can be unavailable under a restricted daemon. Keep the list.
      const raw = await docker(
        "docker ps -a --format '{{json .}}' || exit $?\ndocker stats --no-stream --format '{{json .}}' 2>/dev/null || :",
      )
      return parseContainers(raw)
    },
    async action(id, action) {
      checkId(id)
      if (!['start', 'stop', 'restart'].includes(action)) throw new Error('不支持的 Docker 操作')
      await docker(`docker ${action} ${id}`, 45_000)
    },
    async logs(id) {
      checkId(id)
      return docker(`docker logs --tail 200 ${id} 2>&1`)
    },
    shellCommand(id) {
      checkId(id)
      return `docker exec -it ${id} sh`
    },
  }
}
