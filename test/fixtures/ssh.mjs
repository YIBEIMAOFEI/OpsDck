import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import ssh2 from 'ssh2'

const { Server, utils } = ssh2

function makeKey(passphrase) {
  return generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: {
      type: 'sec1',
      format: 'pem',
      ...(passphrase && { cipher: 'aes-256-cbc', passphrase }),
    },
  }).privateKey
}

// Keep even the SFTP data in memory. Never run incoming shell commands.
function files(stream) {
  const { STATUS_CODE } = utils.sftp
  const content = Buffer.from('Hello, OpsDck!\n')
  const attrs = { mode: 0o100644, mtime: 1700000000, atime: 1700000000, size: content.length }
  const entry = { filename: 'welcome.txt', longname: 'welcome.txt', attrs }
  let listed = false
  stream.on('REALPATH', (id) => stream.name(id, [{ filename: '/', longname: '/', attrs: {} }]))
  stream.on('OPENDIR', (id) => {
    listed = false
    stream.handle(id, Buffer.from('/'))
  })
  stream.on('READDIR', (id) => {
    if (listed) return stream.status(id, STATUS_CODE.EOF)
    listed = true
    stream.name(id, [entry])
  })
  stream.on('STAT', (id, path) => {
    if (path === '/welcome.txt') return stream.attrs(id, attrs)
    if (path === '/large.log') return stream.attrs(id, { ...attrs, size: 1024 * 1024 })
    stream.status(id, STATUS_CODE.NO_SUCH_FILE)
  })
  stream.on('OPEN', (id, path) => stream.handle(id, Buffer.from(path)))
  stream.on('READ', (id, handle, offset, length) => {
    if (offset >= content.length) return stream.status(id, STATUS_CODE.EOF)
    stream.data(id, content.subarray(offset, offset + length))
  })
  stream.on('CLOSE', (id) => stream.status(id, STATUS_CODE.OK))
}

function fakeCommands() {
  let sample = 0,
    running = true
  function reading() {
    const n = ++sample
    return (
      [
        `T\t${86400 + n}`,
        `C\t${400 * n}\t${300 * n}\t4`,
        `N\teth0:\t${n * 2048}\t${n * 4096}`,
        'M\t4194304\t2621440',
        'D\t83886080\t20971520',
        'H\tloopback',
        'O\tLinux',
        running ? `P\t123\t100\t${40 * n}\ttester\t81920\tabcdef123456\tworker` : '',
      ].join('\n') + '\n'
    )
  }
  return (command) => {
    if (command.includes('/proc/stat')) return (sample ? '' : reading()) + reading()
    if (command.startsWith('docker node ls '))
      return [
        {
          Hostname: 'fixture-swarm',
          ManagerStatus: 'Leader',
          Status: 'Ready',
          EngineVersion: '28.0.1',
          Self: true,
        },
        { Name: 'fixture-web', Mode: 'replicated', Replicas: '2/2', Image: 'web:test' },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n')
    if (command.includes('kube get nodes'))
      return [
        'C\tdemo-context',
        'N\tfixture-k8s\tcontrol-plane,\tTrue\tv1.34.2',
        'W\tDeployment\tbackend\tsample-deployment\t1\t2\tapi:test',
      ].join('\n')
    if (command.startsWith('docker ps ')) {
      const rows = [
        {
          ID: 'abcdef123456',
          Names: 'worker',
          Image: 'worker:test',
          State: running ? 'running' : 'exited',
          Status: running ? 'Up 1 hour' : 'Exited (0)',
        },
      ]
      if (running) rows.push({ ID: 'abcdef123456', CPUPerc: '40.0%', MemUsage: '80MiB / 4GiB' })
      return rows.map((row) => JSON.stringify(row)).join('\n')
    }
    if (command.startsWith('docker logs ')) return 'worker ready\n'
    const action = command.match(/^docker (start|stop|restart) abcdef123456$/)
    if (action) {
      running = action[1] !== 'stop'
      return 'abcdef123456\n'
    }
  }
}

function attachSession(accept, execute) {
  const session = accept()
  let size, shell
  session.on('pty', (ok, reject, info) => {
    size = info
    ok?.()
  })
  function openShell(ok, reject) {
    if (!size) return reject()
    shell = ok()
    shell.write(`pty ${size.cols}x${size.rows}\r\n`)
    shell.on('data', (chunk) => shell.write(chunk))
    shell.on('end', () => shell.end())
  }
  session.on('shell', openShell)
  session.on('window-change', (ok, reject, { cols, rows }) => {
    ok?.()
    shell.write(`resize ${cols}x${rows}\r\n`)
  })
  session.on('sftp', (ok) => files(ok()))
  session.on('exec', (ok, reject, { command }) => {
    if (command === 'docker exec -it abcdef123456 sh') return openShell(ok, reject)
    const output = execute(command)
    if (output === undefined) return reject()
    const channel = ok()
    channel.write(output)
    channel.exit(0)
    channel.end()
  })
}

export async function startSSH() {
  const host = '127.0.0.1'
  const username = 'tester'
  const password = randomBytes(16).toString('hex')
  const passphrase = randomBytes(16).toString('hex')
  const privateKey = makeKey(passphrase)
  const userKey = utils.parseKey(privateKey, passphrase)
  const hostKey = makeKey()
  const rawKey = utils.parseKey(hostKey).getPublicSSH()
  const fingerprint = 'SHA256:' + createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '')
  const clients = new Set()
  let attempts = 0
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    clients.add(client)
    client.on('close', () => clients.delete(client))
    client.on('error', () => {}) // Expected when the browser rejects the host key.
    client.on('authentication', (ctx) => {
      if (ctx.method !== 'none') attempts++
      if (ctx.username !== username) return ctx.reject()
      if (ctx.method === 'password' && ctx.password === password) return ctx.accept()
      if (
        ctx.method === 'publickey' &&
        ctx.key.data.equals(userKey.getPublicSSH()) &&
        (!ctx.signature || userKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)
      ) {
        return ctx.accept()
      }
      ctx.reject(['password', 'publickey'])
    })
    const execute = fakeCommands()
    client.on('ready', () => client.on('session', (accept) => attachSession(accept, execute)))
  })
  server.listen(0, host)
  await once(server, 'listening')
  return {
    host,
    port: server.address().port,
    username,
    password,
    passphrase,
    privateKey,
    fingerprint,
    server,
    get attempts() {
      return attempts
    },
    async close() {
      for (const client of clients) client.end()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
