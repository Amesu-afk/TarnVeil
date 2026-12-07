import { spawn } from 'node:child_process'
import { access, copyFile, mkdir, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const args = process.argv.slice(2)
function argument(name, fallback) { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const output = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const captures = resolve(repo, argument('--captures', join(output, 'full')))
const lifecycleCaptures = resolve(repo, argument('--lifecycle-captures', join(output, 'lifecycle')))
await mkdir(captures, { recursive: true }); await mkdir(lifecycleCaptures, { recursive: true })
const log = await open(join(captures, 'server.log'), 'a')
const server = spawn(process.execPath, [join(scripts, 'serve-shadow.mjs'), '--captures', captures], { cwd: repo, stdio: ['ignore', log.fd, log.fd] })
async function run(script, extra) {
  const child = spawn(process.execPath, [join(scripts, script), ...extra], { cwd: repo, stdio: 'inherit' })
  return new Promise((resolveRun, reject) => { child.on('error', reject); child.on('exit', code => resolveRun(code ?? 1)) })
}
try {
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited with ${server.exitCode}; see ${join(captures, 'server.log')}`)
    if (await access(join(captures, 'server.json')).then(() => true, () => false)) break
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  if (!await access(join(captures, 'server.json')).then(() => true, () => false)) throw new Error('Server startup timeout')
  const sceneCode = await run('run-browser-shadow.mjs', ['--captures', captures])
  await copyFile(join(captures, 'server.json'), join(lifecycleCaptures, 'server.json'))
  const lifecycleCode = await run('run-browser-shadow.mjs', ['--captures', lifecycleCaptures, '--lifecycle'])
  const policyCode = await run('run-policy-shadow.mjs', [])
  process.exitCode = sceneCode || lifecycleCode || policyCode
} finally {
  if (server.exitCode === null) server.kill('SIGTERM')
  await new Promise(resolveExit => { if (server.exitCode !== null) resolveExit(); else server.once('exit', resolveExit) })
  await log.close()
}
