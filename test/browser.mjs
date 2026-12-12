// Run after building the web client: node test/browser.mjs
// Set OPSDCK_EXE to an absolute .exe path to test the portable build instead.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants, existsSync } from 'node:fs'
import { copyFile, mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { startSSH } from './fixtures/ssh.mjs'

async function stagePortable(t, source) {
  assert.equal(process.platform, 'win32')
  assert.ok(
    isAbsolute(source) && extname(source).toLowerCase() === '.exe',
    'OPSDCK_EXE must be an absolute .exe path',
  )
  const dir = await mkdtemp(join(tmpdir(), 'OpsDck 便携版 '))
  const exe = join(dir, 'OpsDck.exe')
  let copied = false
  // Remove only our copy. Non-recursive rmdir will flag any unexpected files.
  t.after(async () => {
    if (copied) await unlink(exe)
    await rmdir(dir)
  })
  const cwd = await mkdtemp(join(tmpdir(), 'OpsDck 空目录 '))
  t.after(() => rmdir(cwd))
  await copyFile(source, exe, constants.COPYFILE_EXCL)
  copied = true
  assert.deepEqual(await readdir(dir), ['OpsDck.exe'])
  assert.deepEqual(await readdir(cwd), [])
  const system = process.env.SystemRoot
  return {
    exe,
    cwd,
    env: { SystemRoot: system, WINDIR: system, PATH: join(system, 'System32'), TEMP: cwd, TMP: cwd },
  }
}

async function startGateway(children, portable, port = 0) {
  const command = portable?.exe ?? process.execPath
  const args = portable ? ['--no-browser', '--port=' + port] : ['server/index.mjs']
  const app = spawn(command, args, {
    cwd: portable?.cwd ?? new URL('../', import.meta.url),
    env: portable?.env ?? { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  children.push(app)
  await once(app, 'spawn')
  const lines = createInterface({ input: app.stdout, signal: AbortSignal.timeout(20_000) })
  for await (const line of lines) {
    const origin = line.match(/OpsDck (http:\/\/127\.0\.0\.1:[1-9]\d{0,4})\b/)?.[1]
    if (origin) return origin
  }
  assert.fail('Local server did not announce a loopback URL')
}

async function stopGateway(app) {
  if (app.pid && app.exitCode == null && app.signalCode == null) {
    const closed = once(app, 'close')
    app.kill()
    await closed
  }
}

function chromePath() {
  const paths = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        chromium.executablePath(),
      ]
  const path = paths.find((candidate) => existsSync(candidate))
  assert.ok(path, 'Set CHROME_PATH to the Chrome or Chromium executable')
  return path
}

async function checkStorage(page, ssh) {
  const [local, session] = await page.evaluate(() => [{ ...localStorage }, { ...sessionStorage }])
  const raw = JSON.stringify([local, session])
  for (const secret of [ssh.password, ssh.passphrase, 'PRIVATE KEY']) {
    assert.ok(!raw.includes(secret), 'SSH credentials must not be persisted in browser storage')
  }
  const hosts = JSON.parse(local['opsdck.hosts'])
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].name, 'Smoke SSH')
  const known = JSON.parse(local['opsdck.known'])
  assert.equal(known[JSON.stringify([ssh.host, ssh.port])], ssh.fingerprint)
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const text = (scope, value) => scope.getByText(value, { exact: true }).waitFor()

async function echo(page, pane, marker) {
  await pane.locator('.xterm-screen').click()
  await page.keyboard.type(marker)
  await pane.locator('.xterm-rows').filter({ hasText: marker }).waitFor()
}

async function disconnect(page) {
  await button(page, '关闭 Smoke SSH').click()
  await button(page.getByRole('dialog', { name: '关闭会话' }), '断开连接').click()
  await text(page.locator('.statusbar'), '未连接')
  assert.equal(await page.locator('.xterm').count(), 0)
}

async function exerciseWorkspace(page, ssh) {
  const dialog = page.getByRole('dialog')
  const input = (name) => dialog.locator(`input[name="${name}"]`)
  const status = page.locator('.statusbar')
  const primary = page.locator('.pane').first()
  const secondary = page.locator('.pane').nth(1)
  const inspector = page.locator('.inspector')
  const tab = (name) => inspector.getByRole('button', { name: new RegExp('^' + name) }).click()

  await button(page.locator('header'), '新建连接').click()
  await input('name').fill('Smoke SSH')
  await input('host').fill(ssh.host)
  await input('port').fill(String(ssh.port))
  await input('username').fill(ssh.username)
  await input('password').fill(ssh.password)
  await button(dialog, '保存并连接').click()
  await text(dialog, ssh.fingerprint)
  await button(dialog, '信任并连接').click()
  await text(status, '已连接')
  await text(status, `${ssh.username}@${ssh.host}:${ssh.port}`)
  await checkStorage(page, ssh)
  await echo(page, primary, 'main-ok')
  await text(page.locator('.monitor'), 'loopback')
  await button(page, '暂停采样').click()
  await text(page.locator('.monitor'), '采样已暂停')
  await button(page, '继续采样').click()

  await button(page, '分屏终端').click()
  await echo(page, secondary, 'split-ok')
  assert.ok(!(await primary.textContent()).includes('split-ok'))
  await button(primary, '关闭分屏').click()
  await secondary.waitFor({ state: 'detached' })
  await echo(page, primary, 'survived-close')

  await tab('集群')
  await button(inspector, 'Kubernetes / K3s').click()
  await text(inspector, 'fixture-k8s')
  await button(inspector, '工作负载 1').click()
  await text(inspector, 'sample-deployment')
  await button(inspector, 'Docker Swarm').click()
  await text(inspector, 'fixture-swarm')
  await button(inspector, '工作负载 1').click()
  await text(inspector, 'fixture-web')

  await tab('文件')
  await button(inspector, 'welcome.txt').click()
  await text(dialog, 'Hello, OpsDck!')
  await button(dialog, '完成').click()
  await tab('进程')
  await text(inspector, '123')
  await inspector.getByRole('button', { name: 'worker', exact: true }).first().click()
  await text(dialog, '40.0%')
  await button(dialog, '管理容器').click()
  await text(dialog, 'abcdef123456')
  await button(dialog, '关闭').click()

  await tab('容器')
  await button(inspector, '查看日志 worker').click()
  await text(dialog, 'worker ready')
  await button(dialog, '完成').click()
  for (const [verb, label] of [
    ['stop', '停止'],
    ['start', '启动'],
    ['restart', '重启'],
  ]) {
    await button(inspector, '管理 worker').click()
    await button(dialog, label).click()
    await text(dialog, `docker ${verb} abcdef123456`)
    await button(dialog, '确认' + label).click()
    await text(page.getByRole('status'), '已' + label + ' worker')
    await text(inspector, verb === 'stop' ? '已停止' : '运行中')
  }
  await button(inspector, '进入终端 worker').click()
  await echo(page, secondary, 'container-ok')
  await button(secondary, '关闭分屏').click()
  await disconnect(page)

  // Reopen a persisted profile with a different credential and no second trust prompt.
  await page.reload()
  await page.getByTitle(`${ssh.username}@${ssh.host}:${ssh.port}`, { exact: true }).click()
  assert.ok(!(await input('password').inputValue()), 'Reconnect should require fresh credentials')
  await button(dialog, '私钥').click()
  await dialog.getByLabel('粘贴私钥').fill(ssh.privateKey)
  await input('passphrase').fill(ssh.passphrase)
  await button(dialog, '保存并连接').click()
  await text(status, '已连接')
  await echo(page, primary, 'key-login-ok')
  await checkStorage(page, ssh)
  await disconnect(page)
}

test('OpsDck browser workflow against loopback SSH', { timeout: 90_000 }, async (t) => {
  const source = process.env.OPSDCK_EXE
  if (!source) assert.ok(existsSync(new URL('../dist/index.html', import.meta.url)), 'Run pnpm build first')
  const executablePath = chromePath()
  const children = []
  let browser
  t.after(() => browser?.close())
  t.after(() => Promise.all(children.map(stopGateway)))
  const ssh = await startSSH()
  t.after(() => ssh.close())
  const portable = source && (await stagePortable(t, source))
  const origin = await startGateway(children, portable)
  if (portable) {
    await t.test('portable EXE falls back when the requested port is occupied', async () => {
      const occupied = new URL(origin).port
      const fallback = await startGateway(children, portable, occupied)
      assert.notEqual(new URL(fallback).port, occupied)
      const response = await fetch(fallback + '/api/session', { signal: AbortSignal.timeout(5_000) })
      assert.equal(response.status, 200)
      assert.ok((await response.json()).token)
    })
  }
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(8_000)
  const errors = []
  let trustPrompts = 0
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      if (JSON.parse(payload).type === 'verify') trustPrompts++
    }),
  )
  await page.goto(origin)
  await text(page.locator('header'), '演示环境')
  await page.getByTitle('按内存占用查看进程').click()
  await text(page.locator('.inspector'), '2451')
  await page.locator('button.tab').first().click()
  await button(page, '查看日志 nginx-proxy').click()
  await page
    .getByRole('dialog')
    .getByText(/Loading configuration/)
    .waitFor()
  await button(page, '完成').click()
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').getByPlaceholder('搜索主机或常用命令').fill('df -h')
  await page.keyboard.press('Enter')
  const rows = page.locator('.session:visible .xterm-rows')
  await rows.filter({ hasText: 'df -h' }).waitFor()
  assert.ok(!(await rows.innerText()).includes('/dev/vda1'))
  await page.keyboard.press('Enter')
  await rows.filter({ hasText: '/dev/vda1' }).waitFor()
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } })
  mobile.setDefaultTimeout(6000)
  await mobile.goto(origin)
  await mobile.locator('.session:visible .xterm-rows').filter({ hasText: 'fastfetch' }).waitFor()
  const visible = await mobile.locator('.session:visible .xterm-rows').innerText()
  assert.ok(visible.includes('OS       Ubuntu 22.04.5 LTS x86_64'))
  await button(mobile, '监控侧栏').click()
  await mobile.getByTitle('按 CPU 占用查看进程').click()
  await text(mobile.locator('.inspector'), '1386')
  await mobile.close()
  await exerciseWorkspace(page, ssh)
  assert.equal(trustPrompts, 1)
  assert.deepEqual(errors, [])
})
