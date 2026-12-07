import { spawn } from 'node:child_process'
import { access, mkdir, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const args = process.argv.slice(2)
function argument(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const captures = resolve(repo, argument('--captures', join(repo, 'output/aec-browser-shadow-v1-20261130-resume/full')))
await mkdir(captures, { recursive: true })
const log = await open(join(captures, 'server.log'), 'a')
const server = spawn(process.execPath, [join(scripts, 'serve-shadow.mjs'), ...args], { cwd: repo, stdio: ['ignore', log.fd, log.fd] })
let runner
try {
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited with ${server.exitCode}; see ${join(captures, 'server.log')}`)
    if (await access(join(captures, 'server.json')).then(() => true, () => false)) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (!await access(join(captures, 'server.json')).then(() => true, () => false)) throw new Error('Server startup timeout')
  runner = spawn(process.execPath, [join(scripts, 'run-browser-shadow.mjs'), ...args], { cwd: repo, stdio: 'inherit' })
  const code = await new Promise((resolve, reject) => {
    runner.on('error', reject)
    runner.on('exit', resolve)
  })
  process.exitCode = code ?? 1
} finally {
  if (runner?.exitCode === null) runner.kill()
  if (server.exitCode === null) server.kill('SIGTERM')
  await new Promise(resolve => {
    if (server.exitCode !== null) resolve()
    else server.once('exit', resolve)
  })
  await log.close()
}
