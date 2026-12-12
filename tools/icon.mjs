// Renders public/mark.svg into .cache/opsdck.ico for the portable executable.
// Run once (or after editing the logo): node tools/icon.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sizes = [16, 24, 32, 48, 64, 128, 256]

function chrome() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
      ]
  const found = [...candidates, chromium.executablePath()].find((path) => path && existsSync(path))
  if (!found) throw new Error('找不到 Chrome，可用 CHROME_PATH 指定')
  return found
}

// ICO container with PNG-compressed entries (Vista and later).
function ico(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = 6 + images.length * 16
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += data.length
    return entry
  })
  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)])
}

const svg = await readFile(join(root, 'public/mark.svg'), 'utf8')
const browser = await chromium.launch({ executablePath: chrome(), headless: true })
const images = []
for (const size of sizes) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  })
  await page.setContent(
    `<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  )
  const data = await page.screenshot({ omitBackground: true, type: 'png' })
  images.push({ size, data })
  await page.close()
}
await browser.close()

const target = join(root, '.cache/opsdck.ico')
await mkdir(dirname(target), { recursive: true })
const buffer = ico(images)
await writeFile(target, buffer)
console.log(`已生成 ${target}（${sizes.join('/')} 像素，${(buffer.length / 1024).toFixed(1)} KB）`)
