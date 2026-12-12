import { promisify } from 'node:util'

const maxOutput = 2 * 1024 * 1024
const maxPreview = 128 * 1024

// Only used by createLinux with its fixed set of commands. Never exposed over WS.
export function remoteExec(client, command, timeout = 8000) {
  return new Promise((resolve, reject) => {
    let channel,
      done = false,
      total = 0
    const out = [],
      err = []
    const timer = setTimeout(() => finish(new Error('远程命令超时')), timeout)
    function finish(error, stdout) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (error) {
        reject(error)
        channel?.close()
      } else resolve(stdout)
    }
    const collect = (target) => (chunk) => {
      if (done) return
      total += chunk.length
      if (total > maxOutput) finish(new Error('远程命令输出超过 2 MiB'))
      else target.push(chunk)
    }
    client.exec(command, (error, stream) => {
      if (error) return finish(new Error('无法打开远程命令通道'))
      if (done) return stream.close()
      channel = stream
      stream.on('data', collect(out))
      stream.stderr.on('data', collect(err))
      stream.on('error', () => finish(new Error('远程命令中断')))
      stream.on('close', (code, signal) => {
        if (done) return
        const stdout = Buffer.concat(out).toString()
        if (code === 0 && !signal) return finish(null, stdout)
        const stderr = Buffer.concat(err).toString()
        const message = stderr.trim().slice(0, 1024) || '远程命令执行失败'
        finish(Object.assign(new Error(message), { code, stderr, stdout }))
      })
    })
  })
}

function permissions(kind, bits) {
  const chars = [...'rwxrwxrwx'].map((c, i) => (bits & (256 >> i) ? c : '-'))
  for (const [mask, index, letter] of [
    [0o4000, 2, 's'],
    [0o2000, 5, 's'],
    [0o1000, 8, 't'],
  ]) {
    if (bits & mask) chars[index] = chars[index] === 'x' ? letter : letter.toUpperCase()
  }
  return { dir: 'd', link: 'l', file: '-' }[kind] + chars.join('')
}

async function listDirectory(sftp, target) {
  const path = await promisify(sftp.realpath).call(sftp, target)
  const handle = await promisify(sftp.opendir).call(sftp, path)
  const items = []
  try {
    for (;;) {
      // ssh2 surfaces SSH_FX_EOF (1) as an error for handle-based reads.
      let entries
      try {
        entries = await promisify(sftp.readdir).call(sftp, handle, { full: true })
      } catch (error) {
        if (error.code === 1) break
        throw error
      }
      if (!entries?.length) break
      for (const { filename: name, attrs } of entries) {
        if (name === '.' || name === '..' || name.includes('/')) continue
        if (items.length >= 5000) return { path, items, error: '目录过大，仅显示前 5000 项' }
        const kind = attrs.isDirectory() ? 'dir' : attrs.isSymbolicLink() ? 'link' : 'file'
        items.push({ name, kind, mode: permissions(kind, attrs.mode), size: attrs.size, mtime: attrs.mtime })
      }
    }
    return { path, items }
  } finally {
    await promisify(sftp.close).call(sftp, handle)
  }
}

async function readPreview(sftp, path) {
  const stat = await promisify(sftp.stat).call(sftp, path)
  if (!stat.isFile()) throw new Error('仅支持预览普通文件')
  if (stat.size > maxPreview) throw new Error('文件超过 128 KiB 预览上限')
  // Bound actual reads too, since files can grow after stat().
  const chunks = []
  for await (const chunk of sftp.createReadStream(path, { start: 0, end: maxPreview })) {
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (bytes.length > maxPreview) throw new Error('文件超过 128 KiB 预览上限')
  if (bytes.includes(0)) throw new Error('无法预览二进制文件')
  try {
    return { path, data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    throw new Error('仅支持预览 UTF-8 文本')
  }
}

// Each request owns an isolated SFTP channel. A slow filesystem must not stall the PTY.
export function remoteFiles(client, type, path) {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.length > 4096) {
    throw new Error('文件路径无效')
  }
  return new Promise((resolve, reject) => {
    let channel,
      done = false
    const timer = setTimeout(() => finish(new Error('SFTP 请求超时')), 15_000)
    function finish(error, result) {
      if (done) return
      done = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(result)
      channel?.end()
    }
    client.sftp((error, sftp) => {
      if (error) return finish(new Error('服务器未提供 SFTP 子系统'))
      if (done) return sftp.end()
      channel = sftp
      sftp.on('error', () => finish(new Error('SFTP 连接异常')))
      sftp.once('close', () => finish(new Error('SFTP 连接已关闭')))
      const operation = type === 'ls' ? listDirectory : readPreview
      operation(sftp, path).then((value) => finish(null, value), finish)
    })
  })
}
