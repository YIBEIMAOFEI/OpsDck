// Only these fixed read operations can cross the SSH boundary.
const swarmCommand = `docker node ls --format '{{json .}}' || exit $?
docker service ls --format '{{json .}}'`

// The control-plane labels commonly have empty values. Check the keys.
const nodeFormat = [
  '{{range .items}}N',
  '{{.metadata.name}}',
  '{{range $k, $v := .metadata.labels}}' +
    '{{if or (eq $k "node-role.kubernetes.io/control-plane") (eq $k "node-role.kubernetes.io/master")}}' +
    'control-plane,{{end}}{{end}}',
  '{{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}',
  String.raw`{{.status.nodeInfo.kubeletVersion}}{{"\n"}}{{end}}`,
].join(String.raw`{{"\t"}}`)

// DaemonSets use numberReady/desiredNumberScheduled instead of replica counts.
const workloadFormat = [
  '{range .items[*]}W',
  '{.kind}',
  '{.metadata.namespace}',
  '{.metadata.name}',
  '{.status.readyReplicas}{.status.numberReady}',
  '{.spec.replicas}{.status.desiredNumberScheduled}',
  String.raw`{.spec.template.spec.containers[*].image}{"\n"}{end}`,
].join(String.raw`{"\t"}`)

// Only emit the context name and a local yes/no check for plugin-based auth.
// The approved context is quoted and pinned across both reads.
const kubeCommand = String.raw`if command -v kubectl >/dev/null 2>&1; then
  kube() { kubectl "$@"; }
elif command -v k3s >/dev/null 2>&1; then
  kube() { k3s kubectl "$@"; }
else
  exit 127
fi
ctx=$(kube config current-context) || exit $?
[ -n "$ctx" ] || exit 65
plugin=$(kube config view --context="$ctx" --minify -o go-template='{{range .users}}{{with .user}}{{if or .exec (index . "auth-provider")}}blocked{{end}}{{end}}{{end}}') || exit $?
[ -z "$plugin" ] || exit 78
printf 'C\t%s\n' "$ctx"
kube get nodes --context="$ctx" --request-timeout=8s -o go-template='${nodeFormat}' || exit $?
kube get deployments.apps,statefulsets.apps,daemonsets.apps --all-namespaces --context="$ctx" --request-timeout=8s -o jsonpath='${workloadFormat}'`

function failure(engine, error) {
  // Remote errors may contain server URLs, auth details, or arbitrary text.
  // Classify locally and never forward stdout, stderr, or the command.
  const message = String(error?.stderr || error?.message || '')
  const k8s = engine === 'k8s'
  if (error?.code === 127 || /command not found|(?:docker|kubectl|k3s): not found/i.test(message)) {
    return k8s ? '远程主机未找到 kubectl 或 k3s' : '远程主机未找到 Docker CLI'
  }
  if (k8s && error?.code === 78) return '当前 Kubernetes 上下文依赖外部认证插件，已停止查询'
  if (k8s && (error?.code === 65 || /current-context|no configuration has been provided/i.test(message))) {
    return '远程用户尚未配置可用的 Kubernetes 当前上下文'
  }
  if (!k8s && /not a swarm manager|not part of a swarm|swarm is inactive/i.test(message)) {
    return '请连接已启用 Docker Swarm 的管理节点'
  }
  if (
    /forbidden|permission denied|access denied|unauthorized|must be logged in|provide credentials/i.test(
      message,
    )
  ) {
    return k8s
      ? '请检查当前上下文的认证和列出节点及所有命名空间工作负载的权限'
      : '当前 SSH 用户无权查看 Docker Swarm'
  }
  if (/超时|timeout|timed out|deadline exceeded/i.test(message))
    return '集群查询超时，请检查远程主机到集群的连接'
  if (/超过 2 MiB/.test(message)) return '集群返回的数据超过 2 MiB，无法显示完整列表'
  return k8s
    ? '无法查询 Kubernetes，请检查当前上下文和 API 服务'
    : '无法查询 Docker Swarm，请检查 Docker 服务和管理节点状态'
}

function invalid() {
  throw new Error('集群返回的数据格式异常，请检查远程命令行工具版本')
}

function field(value, max = 253) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    invalid()
  return value.trim()
}

function identifier(value) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(field(value))) invalid()
  return value.trim()
}

function images(value) {
  const names = field(value, 8192).split(/ +/)
  if (!names.every((name) => /^[\w./:@+-]+$/.test(name))) invalid()
  return names.join(', ')
}

function count(value) {
  if (!/^\d{1,10}$/.test(value)) invalid()
  return Number(value)
}

function parseSwarm(lines) {
  const nodes = [],
    workloads = []
  let name = 'Docker Swarm'
  for (const line of lines) {
    let row
    try {
      row = JSON.parse(line)
    } catch {
      invalid()
    }
    if (!row || typeof row !== 'object') invalid()
    if ('Hostname' in row) {
      const hostname = identifier(row.Hostname || row.ID)
      if (row.Self === true) name = 'Swarm @ ' + hostname
      const role = row.ManagerStatus === 'Leader' ? 'Leader' : row.ManagerStatus ? 'Manager' : 'Worker'
      const status = [field(row.Status, 32)]
      if (row.ManagerStatus === 'Unreachable') status.push('Unreachable')
      if (row.Availability && row.Availability !== 'Active') status.push(field(row.Availability, 32))
      nodes.push({
        name: hostname,
        role,
        status: status.join(' · '),
        version: field(row.EngineVersion || '—', 80),
      })
    } else {
      if (!['replicated', 'global', 'replicated-job', 'global-job'].includes(row.Mode)) invalid()
      const replicas = /^(\d+)\/(\d+)(?: \(\d+\/\d+ completed\))?$/.exec(field(row.Replicas, 80))
      if (!replicas) invalid()
      workloads.push({
        name: identifier(row.Name),
        namespace: '',
        kind: row.Mode,
        ready: count(replicas[1]),
        desired: count(replicas[2]),
        image: images(row.Image),
      })
    }
  }
  if (!nodes.length) invalid()
  return { name, nodes, workloads }
}

function parseKube(lines) {
  const nodes = [],
    workloads = []
  const header = lines[0]?.split('\t')
  if (header?.length !== 2 || header[0] !== 'C') invalid()
  const name = field(header[1], 1024)
  for (const line of lines.slice(1)) {
    const parts = line.split('\t')
    if (parts[0] === 'N' && parts.length === 5) {
      const [, node, labels, ready, version] = parts
      if (!/^(?:control-plane,){0,2}$/.test(labels) || !['', 'True', 'False', 'Unknown'].includes(ready))
        invalid()
      nodes.push({
        name: identifier(node),
        role: labels ? 'control-plane' : 'worker',
        status: ready === 'True' ? 'Ready' : ready === 'False' ? 'NotReady' : 'Unknown',
        version: field(version || '—', 80),
      })
    } else if (parts[0] === 'W' && parts.length === 7) {
      const [, kind, namespace, workload, ready, desired, image] = parts
      if (!['Deployment', 'StatefulSet', 'DaemonSet'].includes(kind)) invalid()
      workloads.push({
        name: identifier(workload),
        namespace: identifier(namespace),
        kind,
        image: images(image),
        ready: count(ready || '0'),
        desired: count(desired || (kind === 'DaemonSet' ? '0' : '1')),
      })
    } else invalid()
  }
  return { name, nodes, workloads }
}

export async function inspectCluster(exec, engine) {
  if (engine !== 'swarm' && engine !== 'k8s') throw new Error('不支持的集群类型')
  let raw
  try {
    raw = await exec(engine === 'swarm' ? swarmCommand : kubeCommand, 30_000)
  } catch (error) {
    throw new Error(failure(engine, error))
  }
  if (typeof raw !== 'string') invalid()
  const lines = raw.split(/\r?\n/).filter(Boolean)
  return engine === 'swarm' ? parseSwarm(lines) : parseKube(lines)
}
