import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// The portable build embeds dist/ inside the executable and reads it through the
// SEA asset table. `node server/index.mjs` and the tests keep reading dist/ from
// disk, so both modes share a single read path.
function seaModule() {
  try {
    return process.getBuiltinModule('node:sea')
  } catch {
    return undefined
  }
}

const sea = seaModule()

export const portable = sea?.isSea?.() === true

let root
function distRoot() {
  return (root ??= fileURLToPath(new URL('../dist/', import.meta.url)))
}

// `path` is an already-validated request path: it starts with "/" and contains
// no dot segments, backslashes, colons or NUL bytes. Returns the bytes, or null
// when the asset does not exist.
export async function readAsset(path) {
  const name = path === '/' ? 'index.html' : path.slice(1)
  if (portable) {
    try {
      return Buffer.from(sea.getAsset(name))
    } catch {
      return null
    }
  }
  // Resolve both ends so a symlink inside dist/ cannot escape the directory.
  const base = await realpath(distRoot())
  const file = await realpath(join(base, name))
  const rel = relative(base, file)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) return null
  if (!(await stat(file)).isFile()) return null
  return readFile(file)
}
