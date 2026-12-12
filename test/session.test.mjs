import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import WebSocket from 'ws'
import { startSSH } from './fixtures/ssh.mjs'

let app, origin, token, ssh
const timeout = 10_000

before(
  async () => {
    ssh = await startSSH()
    app = spawn(process.execPath, ['server/index.mjs'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    })
    for await (const line of createInterface({ input: app.stdout })) {
      origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (origin) break
    }
    assert.ok(origin, 'Gateway did not start on loopback')
    const response = await fetch(origin + '/api/session')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    token = (await response.json()).token
    assert.ok(typeof token === 'string' && token.length > 0)
  },
  { timeout },
)

after(
  async () => {
    if (app && app.exitCode == null && app.signalCode == null) {
      const exit = once(app, 'exit')
      app.kill()
      await exit
    }
    await ssh?.close()
  },
  { timeout },
)

async function upgrade(t, requestOrigin, protocols) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', protocols, { origin: requestOrigin })
  t.after(() => ws.terminate())
  await once(ws, 'open')
  assert.equal(ws.protocol, 'opsdck')
  return ws
}

async function connect(t, options = {}) {
  const ws = await upgrade(t, origin, ['opsdck', token])
  const messages = on(ws, 'message', { signal: t.signal, close: ['close'] })
  const closed = once(ws, 'close')
  function send(type, fields) {
    ws.send(JSON.stringify({ type, ...fields }))
  }
  async function receive(type, id) {
    for (;;) {
      const next = await messages.next()
      assert.ok(!next.done, `WebSocket closed while waiting for ${type}`)
      const frame = JSON.parse(next.value[0])
      if (!type) return frame
      if (frame.type === 'metrics' && type !== 'metrics') continue
      assert.equal(frame.type, type, frame.message)
      if (id) assert.equal(frame.id, id)
      return frame
    }
  }
  const { host, port, username, password } = ssh
  send('connect', { host, port, username, password, cols: 100, rows: 30, ...options })
  return { ws, send, receive, closed }
}

test('session API and WebSocket reject foreign origins, absent or invalid tokens', { timeout }, async (t) => {
  const foreign = 'https://other.example'
  const response = await fetch(origin + '/api/session', { headers: { Origin: foreign } })
  assert.equal(response.status, 403)
  const rejected = /Unexpected server response: 403/
  await assert.rejects(upgrade(t, foreign, ['opsdck', token]), rejected)
  await assert.rejects(upgrade(t, undefined, ['opsdck', token]), rejected)
  await assert.rejects(upgrade(t, origin, ['opsdck']), rejected)
  await assert.rejects(upgrade(t, origin, ['opsdck', 'x'.repeat(token.length)]), rejected)
})

test('declining first contact closes the session before credentials are sent', { timeout }, async (t) => {
  const attempts = ssh.attempts
  const { send, receive, closed } = await connect(t)
  assert.equal((await receive('verify')).fingerprint, ssh.fingerprint)
  send('trust', { accept: false })
  await closed
  assert.equal(ssh.attempts, attempts)
})

test(
  'a changed fingerprint blocks authentication without offering first-use trust',
  { timeout },
  async (t) => {
    const attempts = ssh.attempts
    const { receive, closed } = await connect(t, { fingerprint: 'SHA256:' + 'A'.repeat(43) })
    assert.equal((await receive('error')).fatal, true)
    await closed
    assert.equal(ssh.attempts, attempts)
  },
)

test('wrong password fails without reflecting it back to the browser', { timeout }, async (t) => {
  const password = 'invalid-test-password'
  const { receive, closed } = await connect(t, { fingerprint: ssh.fingerprint, password })
  const frame = await receive('error')
  assert.equal(frame.fatal, true)
  assert.ok(!JSON.stringify(frame).includes(password))
  await closed
})

test(
  'first-use trust, password login, PTY resize, isolated shells and disconnect',
  { timeout },
  async (t) => {
    const connected = once(ssh.server, 'connection')
    const { ws, send, receive, closed } = await connect(t)
    const [client] = await connected
    const disconnected = once(client, 'close')
    assert.equal((await receive('verify')).fingerprint, ssh.fingerprint)
    send('trust', { accept: true })
    assert.equal((await receive('ready')).fingerprint, ssh.fingerprint)
    assert.equal((await receive('output', 'main')).data, 'pty 100x30\r\n')
    send('resize', { id: 'main', cols: 115, rows: 42 })
    assert.equal((await receive('output', 'main')).data, 'resize 115x42\r\n')
    send('open', { id: 'second', cols: 90, rows: 25 })
    assert.equal((await receive('output', 'second')).data, 'pty 90x25\r\n')
    send('input', { id: 'second', data: '你好\r' })
    assert.equal((await receive('output', 'second')).data, '你好\r')
    send('close', { id: 'second' })
    await receive('exit', 'second')
    send('input', { id: 'main', data: 'still here\r' })
    assert.equal((await receive('output', 'main')).data, 'still here\r')
    ws.close()
    await Promise.all([closed, disconnected])
  },
)

test('known host accepts an encrypted key and provides read-only SFTP previews', { timeout }, async (t) => {
  const { fingerprint, privateKey, passphrase } = ssh
  const { send, receive } = await connect(t, { fingerprint, password: undefined, privateKey, passphrase })
  assert.equal((await receive('ready')).fingerprint, fingerprint)
  await receive('output', 'main')
  send('ls', { path: '.' })
  const directory = await receive('ls')
  assert.equal(directory.error, undefined)
  assert.equal(directory.path, '/')
  assert.deepEqual(directory.items, [
    { name: 'welcome.txt', kind: 'file', mode: '-rw-r--r--', size: 15, mtime: 1700000000 },
  ])
  send('read', { path: '/welcome.txt' })
  const preview = await receive('read')
  assert.equal(preview.error, undefined)
  assert.equal(preview.data, 'Hello, OpsDck!\n')
  send('read', { path: '/large.log' })
  const large = await receive('read')
  assert.ok(large.error)
  assert.ok(!large.data)
})

async function monitor(t) {
  const { send, receive } = await connect(t, { fingerprint: ssh.fingerprint })
  await receive('ready')
  // Initial PTY output and the metrics sample travel on independent channels.
  const initial = [await receive(), await receive()]
  const sample = initial.find((frame) => frame.type === 'metrics')
  assert.ok(sample)
  return { send, receive, sample }
}

test('metrics associate a process with the correct container and its terminal', { timeout }, async (t) => {
  const { send, receive, sample } = await monitor(t)
  assert.equal(sample.cpu, 25)
  assert.equal(sample.memoryUsed, 1536)
  assert.equal(sample.processes[0].cpu, 40)
  const id = sample.processes[0].container
  assert.equal(id, 'abcdef123456')
  send('containers')
  const { items } = await receive('containers')
  assert.equal(items[0].id, id)
  assert.equal(items[0].memory, 80)
  send('logs', { id })
  assert.equal((await receive('logs', id)).data, 'worker ready\n')
  send('open', { id: 'container', container: id, cols: 80, rows: 24 })
  assert.equal((await receive('output', 'container')).data, 'pty 80x24\r\n')
})

test('container actions update subsequent status reads over SSH', { timeout }, async (t) => {
  const { send, receive } = await monitor(t)
  const id = 'abcdef123456'
  for (const action of ['stop', 'start', 'restart']) {
    send('action', { id, action })
    const reply = await receive('action', id)
    assert.equal(reply.error, undefined)
    assert.equal(reply.action, action)
    send('containers')
    const { items } = await receive('containers')
    assert.equal(items[0].state, action === 'stop' ? 'exited' : 'running')
  }
})

test('unsupported cluster engines are rejected without interrupting the PTY', { timeout }, async (t) => {
  const { send, receive } = await monitor(t)
  send('cluster', { engine: 'unknown' })
  const frame = await receive('cluster')
  assert.equal(frame.engine, 'unknown')
  assert.match(frame.error, /不支持的集群引擎/)
  assert.equal(frame.cluster, undefined)
  send('input', { id: 'main', data: 'still connected' })
  assert.equal((await receive('output', 'main')).data, 'still connected')
})

test('a large terminal paste keeps the session usable', { timeout }, async (t) => {
  const { send, receive } = await connect(t)
  assert.equal((await receive('verify')).fingerprint, ssh.fingerprint)
  send('trust', { accept: true })
  await receive('ready')
  assert.equal((await receive('output', 'main')).data, 'pty 100x30\r\n')

  // One paste used to arrive as a single frame that exceeded the gateway's
  // payload limit, which closed the socket and destroyed the whole session.
  const data = 'x'.repeat(2 * 1024 * 1024)
  send('input', { id: 'main', data })
  let echoed = 0
  while (echoed < data.length) echoed += (await receive('output', 'main')).data.length
  assert.equal(echoed, data.length)

  send('input', { id: 'main', data: 'still here\r' })
  assert.equal((await receive('output', 'main')).data, 'still here\r')
})

test('pausing one monitor still permits manual sampling and separate polling', { timeout }, async (t) => {
  const paused = await monitor(t)
  paused.send('interval', { seconds: 0 })
  paused.send('sample')
  assert.equal((await paused.receive('metrics')).uptime, paused.sample.uptime + 1)

  const live = await monitor(t)
  for (const seconds of [5, 10, 3]) live.send('interval', { seconds })
  assert.equal((await live.receive('metrics')).uptime, live.sample.uptime + 1)

  // After a full poll cycle, no sample should be queued before the error.
  paused.send('interval', { seconds: 1 })
  assert.equal((await paused.receive()).type, 'error')
})
