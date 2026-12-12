import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createLinux } from '../server/linux.mjs'

const id = 'abcdef012345'
const warm = [
  'T\t90',
  'C\t10000\t8000\t2',
  'N\teth0:\t1000\t500',
  'P\t101\t400\t30\t\t0\t\tworker (1)',
  'P\t102\t200\t45\t\t0\t\told',
]
const current = [
  'T\t91',
  'C\t10200\t8150\t2',
  'N\teth0:\t1200\t550',
  'N\teth1:\t123456789\t500',
  'M\t8192000\t4096000',
  'H\tbox',
  'O\t"Debian GNU/Linux 12 (bookworm)"',
  'P\t101\t400\t75\tapp\t2048\tabcdef012345\tworker (1)',
  'P\t102\t9070\t80\troot\t10240\t\tnew',
  'D\t10240000\t2048000',
]

test('one SSH call yields an initial delta and concurrent callers share it', async () => {
  const commands = []
  const host = createLinux(async (command) => {
    commands.push(command)
    return ['login message', ...warm, ...current].join('\r\n')
  })
  const [first, second] = await Promise.all([host.sample(), host.sample()])
  assert.equal(commands.length, 1)
  assert.match(commands[0], /collect 1/)
  assert.deepEqual(first, second)
  assert.deepEqual(first, {
    uptime: 91,
    cores: 2,
    hostname: 'box',
    os: 'Debian GNU/Linux 12 (bookworm)',
    memoryTotal: 8000,
    memoryUsed: 4000,
    diskTotal: 10000,
    diskUsed: 2000,
    cpu: 25,
    rx: 200,
    tx: 50,
    processes: [
      { pid: 101, name: 'worker (1)', user: 'app', memory: 2, container: id, cpu: 45 },
      // PID was reused. Never attribute the previous process's ticks to it.
      { pid: 102, name: 'new', user: 'root', memory: 10, cpu: 0 },
    ],
  })
})

test('rates use remote elapsed seconds, ignore counter resets and survive bad responses', async () => {
  const commands = []
  const outputs = [
    current.join('\n'),
    'T\t92\n',
    [
      'T\t93',
      'C\t10600\t8350\t2',
      'N\teth0:\t1800\t750',
      'N\teth1:\t10\t900',
      'P\t101\t400\t375\tapp\t3072\t\tworker',
      current[4],
      current[9],
    ].join('\n'),
    current.join('\n'),
  ]
  const host = createLinux(async (command) => {
    commands.push(command)
    return outputs.shift()
  })
  await host.sample()
  await assert.rejects(host.sample(), /无法读取 Linux 指标/)
  const reading = await host.sample()
  assert.doesNotMatch(commands[2], /collect 1/)
  assert.equal(reading.cpu, 50)
  assert.equal(reading.rx, 300)
  assert.equal(reading.tx, 300)
  assert.equal(reading.processes[0].cpu, 150)
  const afterReset = await host.sample()
  assert.equal(afterReset.cpu + afterReset.rx + afterReset.tx, 0)
})

test('JSON docker ps and stats join by ID, stats remain optional', async () => {
  const rows = [
    { ID: id, Names: 'web', Image: 'nginx', State: 'running', Status: 'Up 1 hour', Ports: '8080->80/tcp' },
    { ID: 'aaabbbcccddd', Names: 'api', Image: 'api:1', State: 'exited', Status: 'Exited (1)' },
    { ID: '000111222333', Names: 'db', Image: 'mysql', State: 'running', Status: 'Up 4 hours' },
    { ID: '000111222333', CPUPerc: '0.1%', MemUsage: '32KiB / 1GiB' },
    { ID: id, CPUPerc: '114.64%', MemUsage: '1.5GiB / 8GiB' },
  ]
  const host = createLinux(async (cmd) => {
    assert.match(cmd, /docker ps -a/)
    assert.match(cmd, /docker stats --no-stream/)
    return rows.map((row) => JSON.stringify(row)).join('\n')
  })
  const list = await host.containers()
  assert.deepEqual(list[0], {
    id,
    name: 'web',
    image: 'nginx',
    state: 'running',
    status: 'Up 1 hour',
    ports: '8080->80/tcp',
    cpu: 114.64,
    memory: 1536,
  })
  assert.equal(list[1].cpu, undefined)
  assert.equal(list[2].memory, 32 / 1024)
  assert.deepEqual(await createLinux(async () => '').containers(), [])
})

test('container commands reject untrusted IDs and actions before calling SSH', async () => {
  const commands = []
  const host = createLinux(async (cmd, timeout) => {
    commands.push([cmd, timeout])
    return 'output'
  })
  for (const bad of [null, [id], 123456789012, 'abc', id + '\n', id + '; echo x', '--help', 'a'.repeat(65)]) {
    await assert.rejects(host.action(bad, 'start'), /容器 ID/)
    await assert.rejects(host.logs(bad), /容器 ID/)
    assert.throws(() => host.shellCommand(bad), /容器 ID/)
  }
  for (const bad of ['rm', 'start; echo x', ['start'], null, 'toString']) {
    await assert.rejects(host.action(id, bad), /不支持/)
  }
  assert.equal(commands.length, 0)
  for (const action of ['start', 'stop', 'restart']) await host.action(id, action)
  assert.equal(await host.logs(id), 'output')
  assert.deepEqual(commands, [
    ['docker start ' + id, 45000],
    ['docker stop ' + id, 45000],
    ['docker restart ' + id, 45000],
    ['docker logs --tail 200 ' + id + ' 2>&1', undefined],
  ])
  const full = '0'.repeat(64)
  assert.equal(host.shellCommand(full), 'docker exec -it ' + full + ' sh')
})

test('Docker errors explain missing CLI, permissions and daemon status', async () => {
  for (const [text, expected] of [
    ['docker: command not found', /未找到 Docker/],
    ['permission denied while trying to connect', /无权/],
    ['Cannot connect to the Docker daemon', /无法连接 Docker/],
  ]) {
    await assert.rejects(
      createLinux(async () => {
        throw new Error(text)
      }).containers(),
      expected,
    )
  }
})

test('process list keeps an idle memory hog outside the first 50 CPU results', async () => {
  const tasks = (n) =>
    Array.from({ length: 120 }, (_, i) =>
      ['P', i + 1, '1', i * n, 'ops', (120 - i) * 1024, '', 'proc'].join('\t'),
    )
  const snapshot = await createLinux(async () =>
    [...warm.slice(0, 3), ...tasks(1), ...current.slice(0, 7), current.at(-1), ...tasks(2)].join('\n'),
  ).sample()
  assert.equal(snapshot.processes.length, 100)
  assert.equal(snapshot.processes[0].pid, 120)
  assert.equal(snapshot.processes.at(-1).pid, 1)
})

if (process.platform === 'linux') {
  test('executes the actual collector against Linux procfs', async () => {
    const host = createLinux(async (command) => {
      const { stdout } = await promisify(execFile)('/bin/sh', ['-c', command], { maxBuffer: 2 * 1024 ** 2 })
      return stdout
    })
    const result = await host.sample()
    assert.ok(result.cpu >= 0 && result.cpu <= 100)
    assert.ok(
      result.os && result.hostname && result.cores > 0 && result.memoryTotal > 0 && result.diskTotal > 0,
    )
    assert.ok(result.processes.length > 0)
  })
}
