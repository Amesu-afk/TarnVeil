import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const temporary = await mkdtemp(join(tmpdir(), 'aec-kernels-'))
const kernels = [
  ['aec-kernel.as.ts', '../aec-kernel.ts'],
  ['aec-evidence-kernel.as.ts', '../aec-evidence-kernel.ts'],
  ['aec-spectral-kernel.as.ts', '../aec-spectral-kernel.ts'],
  ['aec-delay-scan-kernel.as.ts', '../aec-delay-scan-kernel.ts'],
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

function compiler() {
  if (process.env.ASC_PATH) return { command: process.execPath, prefix: [process.env.ASC_PATH] }
  try { return { command: process.execPath, prefix: [require.resolve('assemblyscript/bin/asc')] } } catch { /* fall through to pinned npx */ }
  return { command: process.platform === 'win32' ? 'npx.cmd' : 'npx', prefix: ['--yes', '--package=assemblyscript@0.28.21', 'asc'] }
}

try {
  const { command, prefix } = compiler()
  for (const [sourceName, wrapperName] of kernels) {
    const source = resolve(HERE, sourceName)
    const output = join(temporary, sourceName.replace(/\.as\.ts$/, '.wasm'))
    const result = spawnSync(command, [...prefix, source, '-o', output, '--optimizeLevel', '3', '--shrinkLevel', '0', '--runtime', 'stub', '--noAssert'], { stdio: 'inherit' })
    if (result.status !== 0) throw new Error(`AssemblyScript failed for ${sourceName}`)
    const wasm = await readFile(output)
    const wrapperPath = resolve(HERE, wrapperName)
    const wrapper = await readFile(wrapperPath, 'utf8')
    if (!/^const WASM_BASE64 = .*$/m.test(wrapper)) throw new Error(`WASM_BASE64 marker missing in ${wrapperPath}`)
    const updated = wrapper.replace(/^const WASM_BASE64 = .*$/m, `const WASM_BASE64 = ${JSON.stringify(wasm.toString('base64'))}`)
    await writeFile(wrapperPath, updated)
    console.log(JSON.stringify({ source: sourceName, sourceSha256: sha(await readFile(source)), wasmBytes: wasm.length, wasmSha256: sha(wasm), wrapper: wrapperName }))
  }
} finally {
  await rm(temporary, { recursive: true, force: true })
}
