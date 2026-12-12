import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectCluster } from '../server/clusters.mjs'

const manager = {
  Hostname: 'swarm-1',
  Self: true,
  ManagerStatus: 'Leader',
  Availability: 'Active',
  Status: 'Ready',
  EngineVersion: '28.1.0',
  TLSStatus: 'Ready',
  ID: 'unused',
}
const service = {
  Name: 'shop_web',
  Mode: 'replicated',
  Replicas: '2/3',
  Image: 'nginx:alpine',
  Ports: 'unused',
}
const jsonLines = (...rows) => rows.map((row) => JSON.stringify(row)).join('\r\n')

test('Swarm reads only node and service summaries over one SSH channel', async () => {
  const calls = []
  const result = await inspectCluster(async (cmd, ms) => {
    calls.push({ cmd, ms })
    return jsonLines(
      manager,
      { ...manager, Hostname: 'swarm-2', Self: false, ManagerStatus: '', Availability: 'Drain' },
      { ...manager, Hostname: 'swarm-3', Self: false, ManagerStatus: 'Unreachable', Status: 'Down' },
      service,
      { ...service, Mode: 'replicated-job', Name: 'load', Replicas: '1/2 (6/10 completed)' },
    )
  }, 'swarm')
  assert.deepEqual(calls, [
    {
      cmd: "docker node ls --format '{{json .}}' || exit $?\ndocker service ls --format '{{json .}}'",
      ms: 30000,
    },
  ])
  assert.deepEqual(result, {
    name: 'Swarm @ swarm-1',
    nodes: [
      { name: 'swarm-1', role: 'Leader', status: 'Ready', version: '28.1.0' },
      { name: 'swarm-2', role: 'Worker', status: 'Ready · Drain', version: '28.1.0' },
      { name: 'swarm-3', role: 'Manager', status: 'Down · Unreachable', version: '28.1.0' },
    ],
    workloads: [
      { name: 'shop_web', namespace: '', kind: 'replicated', ready: 2, desired: 3, image: 'nginx:alpine' },
      { name: 'load', namespace: '', kind: 'replicated-job', ready: 1, desired: 2, image: 'nginx:alpine' },
    ],
  })
})

test('Kubernetes uses pinned context, read-only projections, K3s fallback and an auth plugin check', async () => {
  const calls = []
  const result = await inspectCluster(async (cmd, ms) => {
    calls.push({ cmd, ms })
    return [
      'C\tprod / east',
      'N\tmaster-01\tcontrol-plane,control-plane,\tTrue\tv1.32.2+k3s1',
      'N\tnode-01\t\tFalse\tv1.32.2+k3s1',
      'N\tnode-02\t\tUnknown\tv1.32.2+k3s1',
      'W\tDeployment\tdefault\tapi\t2\t3\tregistry:5000/svc:3 proxy@sha256:abcd',
      'W\tStatefulSet\tdata\tdb\t\t0\tpostgres:18',
      'W\tDaemonSet\tmonitoring\tlogs\t1\t2\tlogs:1',
      '',
    ].join('\n')
  }, 'k8s')
  assert.equal(calls.length, 1)
  const [{ cmd, ms }] = calls
  assert.equal(ms, 30000)
  assert.match(cmd, /command -v kubectl[\s\S]*command -v k3s[\s\S]*k3s kubectl/)
  assert.match(cmd, /config current-context/)
  assert.match(cmd, /config view .*--minify -o go-template=.*\.exec .*auth-provider.*\n.*exit 78\n/)
  assert.match(cmd, /kube get nodes --context="\$ctx".*-o go-template=/)
  assert.match(
    cmd,
    /kube get deployments\.apps,statefulsets\.apps,daemonsets\.apps --all-namespaces --context="\$ctx".*-o jsonpath=/,
  )
  assert.doesNotMatch(
    cmd,
    /--raw|--flatten|secrets|\.env\b|\.token|\.password|sudo|curl|wget|\b(?:apply|edit|install|delete|patch|create|scale)\b/,
  )
  assert.deepEqual(result, {
    name: 'prod / east',
    nodes: [
      { name: 'master-01', role: 'control-plane', status: 'Ready', version: 'v1.32.2+k3s1' },
      { name: 'node-01', role: 'worker', status: 'NotReady', version: 'v1.32.2+k3s1' },
      { name: 'node-02', role: 'worker', status: 'Unknown', version: 'v1.32.2+k3s1' },
    ],
    workloads: [
      {
        name: 'api',
        namespace: 'default',
        kind: 'Deployment',
        ready: 2,
        desired: 3,
        image: 'registry:5000/svc:3, proxy@sha256:abcd',
      },
      { name: 'db', namespace: 'data', kind: 'StatefulSet', ready: 0, desired: 0, image: 'postgres:18' },
      { name: 'logs', namespace: 'monitoring', kind: 'DaemonSet', ready: 1, desired: 2, image: 'logs:1' },
    ],
  })
})

test('empty workload lists work for both engines', async () => {
  const swarm = await inspectCluster(async () => jsonLines(manager), 'swarm')
  assert.deepEqual(swarm.workloads, [])
  const kube = await inspectCluster(async () => 'C\tdefault\n', 'k8s')
  assert.deepEqual(kube, { name: 'default', nodes: [], workloads: [] })
})

test('rejects unrecognized engines locally and rejects malformed rows without quoting remote data', async () => {
  let calls = 0
  for (const engine of [null, undefined, ['k8s'], 'swarm; echo x', 'k3s', 'K8s']) {
    await assert.rejects(
      inspectCluster(async () => {
        calls++
      }, engine),
      /不支持/,
    )
  }
  assert.equal(calls, 0)
  for (const [engine, output] of [
    ['swarm', '{bad-json'],
    ['swarm', jsonLines(manager, { ...service, Replicas: '-1/3' })],
    ['swarm', jsonLines(manager, { ...service, Name: 'bad\tname' })],
    ['swarm', jsonLines({ ...manager, EngineVersion: '\x1b[31m' })],
    ['k8s', 'C\tdefault\nW\tSecret\tdefault\tname\t1\t2\tweb'],
    ['k8s', 'C\tdefault\nW\tDeployment\tdefault\tname\t1\t2\t$(run)'],
    ['k8s', 'C\tdefault\nW\tDeployment\tdefault\tname\tbad\t0\tweb'],
    ['k8s', 'C\tdefault\nN\tnode\t\tTrue\tversion\textra'],
    ['k8s', ''],
  ]) {
    await assert.rejects(
      inspectCluster(async () => output, engine),
      /集群返回的数据格式异常/,
    )
  }
})

test('reports useful failure categories without exposing SSH output', async () => {
  for (const [engine, code, stderr, expected] of [
    ['swarm', 127, '', /未找到 Docker/],
    ['swarm', 1, 'This node is not a swarm manager.', /管理节点/],
    ['swarm', 1, 'permission denied while trying to connect', /无权/],
    ['k8s', 127, '', /未找到 kubectl 或 k3s/],
    ['k8s', 78, '', /认证插件/],
    ['k8s', 1, 'current-context is not set', /当前上下文/],
    ['k8s', 1, 'Forbidden', /权限/],
    ['k8s', 1, 'deadline exceeded', /超时/],
    ['k8s', 1, 'unrecognized failure', /API 服务/],
  ]) {
    const exec = async () => {
      throw Object.assign(new Error('private'), { code, stdout: 'private', stderr: stderr + ' private' })
    }
    await assert.rejects(inspectCluster(exec, engine), (error) => {
      assert.match(error.message, expected)
      assert.doesNotMatch(error.message, /private/)
      return true
    })
  }
})
