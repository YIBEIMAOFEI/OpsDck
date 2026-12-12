// Builds the portable single-file Windows executable: OpsDck.exe.
//
//   node tools/package.mjs [--skip-build] [--out=dist-portable/OpsDck.exe]
//
// The executable is the official Node.js runtime with two extra resources:
// the SEA blob (bundled server + embedded dist/) injected by postject, and the
// version information / icon written by resedit. Nothing is extracted at run
// time, so the file can be copied to a machine without Node.js or pnpm.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { get } from 'node:https'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cache = join(root, '.cache')
const work = join(cache, 'package')
const dist = join(root, 'dist')
const nodeVersion = process.env.OPSDCK_NODE_VERSION ?? '24.24.0'
const sentinel = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

const args = process.argv.slice(2)
const skipBuild = args.includes('--skip-build')
const outArg = args.find((a) => a.startsWith('--out='))
const output = resolve(root, outArg ? outArg.slice('--out='.length) : 'dist-portable/OpsDck.exe')

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: root, ...options })
  if (result.status !== 0)
    throw new Error(`${relative(root, command) || command} 执行失败（退出码 ${result.status}）`)
}

function step(text) {
  console.log(`\n\u001b[36m▶ ${text}\u001b[0m`)
}

async function download(url, file) {
  console.log(`  下载 ${url}`)
  const response = await new Promise((resolveRequest, reject) => {
    get(url, (res) => {
      if (res.statusCode === 302 || res.statusCode === 301)
        return resolveRequest(download(res.headers.location, file))
      if (res.statusCode !== 200) return reject(new Error(`下载失败：HTTP ${res.statusCode}`))
      resolveRequest(res)
    }).on('error', reject)
  })
  await pipeline(response, createWriteStream(file))
}

// The runtime has to be the official build: it links the CRT statically, so a
// copied OpsDck.exe starts on a machine without the Visual C++ redistributable.
async function runtime() {
  const configured = process.env.OPSDCK_NODE_EXE
  if (configured) {
    const path = resolve(configured)
    await stat(path)
    return path
  }
  const dir = join(cache, 'node', `v${nodeVersion}`)
  const exe = join(dir, 'node.exe')
  try {
    return (await stat(exe), exe)
  } catch {}
  const zip = join(cache, 'node', `node-v${nodeVersion}-win-x64.zip`)
  await mkdir(dirname(zip), { recursive: true })
  await download(`https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-win-x64.zip`, zip)
  await mkdir(dir, { recursive: true })
  run('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dir}' -Force`,
  ])
  await copyFile(join(dir, `node-v${nodeVersion}-win-x64`, 'node.exe'), exe)
  return exe
}

function walk(directory, prefix = '') {
  return readdir(directory, { withFileTypes: true })
    .then((entries) =>
      Promise.all(
        entries.map((entry) => {
          const name = prefix ? prefix + '/' + entry.name : entry.name
          return entry.isDirectory() ? walk(join(directory, entry.name), name) : [name]
        }),
      ),
    )
    .then((groups) => groups.flat())
}

async function main() {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const version = pkg.version ?? '0.0.0'
  if (process.platform !== 'win32') throw new Error('便携版只能在 Windows 上构建')

  if (!skipBuild) {
    step('类型检查并构建前端')
    run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit'])
    run(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'])
  }

  step('准备运行时')
  const node = await runtime()
  const reported = spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' }).stdout?.trim()
  if (!reported) throw new Error(`无法执行运行时 ${node}`)
  if (Number(reported.split('.')[0]) < 24) throw new Error(`构建需要 Node.js 24+ 运行时，当前为 ${reported}`)
  console.log(`  运行时 ${reported}（${((await stat(node)).size / 1024 ** 2) | 0} MB）`)

  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })

  step('打包服务端')
  const esbuild = require('esbuild')
  await esbuild.build({
    entryPoints: [join(root, 'server/index.mjs')],
    outfile: join(work, 'opsdck.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    logLevel: 'warning',
    legalComments: 'none',
    // ssh2 probes an optional prebuilt binding at runtime and falls back to its
    // portable crypto implementation; ws probes optional native helpers the same way.
    external: ['*.node', 'bufferutil', 'utf-8-validate'],
    define: {
      // Only reached by `node server/index.mjs`; the portable build reads assets
      // from the SEA table instead of the filesystem.
      'import.meta.url': '"file:///opsdck-bundle/"',
      __OPSDCK_VERSION__: JSON.stringify(version),
    },
    banner: { js: `// OpsDck ${version} — 便携版构建产物` },
  })
  console.log(`  ${((await stat(join(work, 'opsdck.cjs'))).size / 1024) | 0} KB`)

  step('生成 SEA blob 并写入资源')
  const assets = {}
  for (const name of await walk(dist)) assets[name] = join(dist, name)
  if (!assets['index.html']) throw new Error('dist/index.html 不存在，请先执行 pnpm build')
  await writeFile(
    join(work, 'sea-config.json'),
    JSON.stringify(
      {
        main: 'opsdck.cjs',
        output: 'sea-prep.blob',
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
        assets,
      },
      null,
      2,
    ),
  )
  run(node, ['--experimental-sea-config', 'sea-config.json'], { cwd: work })

  await mkdir(dirname(output), { recursive: true })
  await copyFile(node, output)
  const { inject } = require('postject')
  await inject(output, 'NODE_SEA_BLOB', await readFile(join(work, 'sea-prep.blob')), {
    sentinelFuse: sentinel,
    overwrite: true,
  })

  step('写入版本信息')
  const ResEdit = require('resedit')
  const exe = ResEdit.NtExecutable.from(await readFile(output), { ignoreCert: true })
  const resources = ResEdit.NtExecutableResource.from(exe)
  const [info] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries)
  const [major, minor, patch] = version.split('.').map((n) => Number(n) || 0)
  if (info) {
    info.setFileVersion(major, minor, patch, 0)
    info.setProductVersion(major, minor, patch, 0)
    info.removeAllStringValues({ lang: 1033, codepage: 1200 })
    info.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        ProductName: 'OpsDck',
        FileDescription: 'OpsDck SSH 运维工作台',
        FileVersion: version,
        ProductVersion: version,
        OriginalFilename: 'OpsDck.exe',
        InternalName: 'OpsDck',
        CompanyName: 'OpsDck',
        LegalCopyright: '',
      },
    )
    info.outputToResourceEntries(resources.entries)
  }
  const iconPath = join(cache, 'opsdck.ico')
  if (
    await stat(iconPath).then(
      () => true,
      () => false,
    )
  ) {
    const icon = ResEdit.Data.IconFile.from(await readFile(iconPath))
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      1,
      1033,
      icon.icons.map((entry) => entry.data),
    )
    console.log('  已写入图标')
  } else {
    console.log('  未找到 .cache/opsdck.ico，跳过图标')
  }
  resources.outputResource(exe)
  await writeFile(output, Buffer.from(exe.generate()))

  const bytes = await stat(output)
  const sha = createHash('sha256')
    .update(await readFile(output))
    .digest('hex')
  const folder = dirname(output)

  step('生成发布文件')
  await writeFile(join(folder, 'SHA256.txt'), `${sha}  OpsDck.exe\n`)
  await writeFile(
    join(folder, '使用说明.txt'),
    `OpsDck 便携版 ${version}
${'='.repeat(`OpsDck 便携版 ${version}`.length)}

单文件程序：不需要安装 Node.js，也不需要管理员权限。系统要求 Windows 10/11 x64。

开始使用
  1. 双击 OpsDck.exe。弹出黑色窗口后会自动打开浏览器 http://127.0.0.1:4317/
  2. 点「新建连接」，填写服务器地址、端口、用户名，选择密码或私钥。
  3. 第一次连接时核对服务器的 SHA-256 指纹，确认后才会发送登录凭据。
  4. 关闭黑色窗口即停止服务。

命令行
  OpsDck.exe --port=4318     指定端口（默认 4317）
  OpsDck.exe --no-browser    不自动打开浏览器
  OpsDck.exe --help          查看全部参数

常见问题
  · 端口被占用：程序会自动改用空闲端口，实际地址见黑色窗口第一行。
  · 提示“Windows 已保护你的电脑”：本程序未做代码签名，点“更多信息 → 仍要运行”。
  · 杀毒软件报警：单文件打包的 Node.js 程序常被启发式规则误判。可以加入信任，
    或改用源码运行（pnpm install && pnpm build && pnpm start）。
  · 主机配置保存在浏览器本地存储中。换浏览器、换电脑或清除浏览数据后需要重新添加；
    密码和私钥不会保存，每次连接都要重新输入。
  · 程序只监听 127.0.0.1，不对外网开放。不要把这个端口转发到公网。
`,
  )
  const zip = join(folder, `OpsDck-${version}-win-x64.zip`)
  await rm(zip, { force: true })
  run('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -LiteralPath '${join(folder, 'OpsDck.exe')}','${join(folder, '使用说明.txt')}','${join(folder, 'SHA256.txt')}' -DestinationPath '${zip}' -Force`,
  ])

  console.log('\n\u001b[32m✔ 便携版已生成\u001b[0m')
  console.log(`  程序  ${output}`)
  console.log(`  发布包 ${zip}`)
  console.log(`  版本  ${version}`)
  console.log(`  大小  ${(bytes.size / 1024 ** 2).toFixed(1)} MB`)
  console.log(`  SHA256 ${sha}`)
}

main().catch((error) => {
  console.error(`\n\u001b[31m✖ ${error.message}\u001b[0m`)
  process.exitCode = 1
})
