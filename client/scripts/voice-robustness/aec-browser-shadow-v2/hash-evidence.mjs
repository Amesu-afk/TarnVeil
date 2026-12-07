import { access, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from '../checkpoint.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const output = join(repo, 'output/aec-browser-shadow-v2-20261130')
const files = []
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.vite-cache' || entry.name === 'evidence-sha256.txt') continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await walk(path)
    else files.push(path)
  }
}
for (const directory of ['full', 'lifecycle', 'fixtures', 'policy-audio']) await walk(join(output, directory))
await walk(scripts)
files.push(join(output, 'frozen-inputs.json'), join(output, 'fixture-manifest.json'), join(output, 'policy-run.json'), join(output, 'policy-lifecycle.json'), join(output, 'score.json'), join(output, 'report.md'))
const rows = []
for (const path of files.sort()) rows.push(`${digest(await readFile(path))}  ${relative(repo, path).replaceAll('\\', '/')}`)
const target = join(output, 'evidence-sha256.txt')
if (await access(target).then(() => true, () => false)) throw new Error('evidence-sha256.txt already exists')
await writeFile(target, `${rows.join('\n')}\n`, 'utf8')
console.log(`Hashed ${rows.length} files into ${target}`)
