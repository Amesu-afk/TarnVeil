// Score native/GPU screening outputs using the same metric as the WASM audit.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { readWav } from './wav.mjs'
import { compareQuality, measureQuality } from './smartnet-quality-metrics.mjs'
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
const casesPath = resolve(args.get('--cases')), output = resolve(args.get('--waves')), rows = []
const cases = JSON.parse(await readFile(casesPath, 'utf8')).cases
for (const scene of cases) for (const attenuation of [0, 15, 30]) {
  const input = readWav(await readFile(resolve(dirname(casesPath), scene.input))), target = readWav(await readFile(resolve(dirname(casesPath), scene.target)))
  const enhanced = readWav(await readFile(resolve(output, `${scene.id}-${attenuation}.wav`)))
  if ([input, target, enhanced].some(x => x.sampleRate !== 48000) || input.samples.length !== target.samples.length || enhanced.samples.length < input.samples.length) throw new Error('Expected aligned 48k waves')
  const level = 10 ** (-attenuation / 20)
  rows.push({ scene: scene.id, kind: scene.kind, split: scene.split, attenuation, ...measureQuality(input.samples.map(x => x * level), enhanced.samples, target.samples.map(x => x * level), level),
    finite: enhanced.samples.every(Number.isFinite), peak: enhanced.samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0) })
}
await writeFile(resolve(args.get('--out')), JSON.stringify({ boundary: 'Offline quality metrics; native/GPU screening does not establish browser performance', rows }, null, 2))
if (args.get('--baseline')) {
  const baseline = JSON.parse(await readFile(resolve(args.get('--baseline')), 'utf8'))
  const comparison = compareQuality(baseline.rows ?? baseline, rows)
  await writeFile(resolve(args.get('--out')).replace(/\.json$/, '-comparison.json'), JSON.stringify(comparison, null, 2))
  console.log(JSON.stringify({ cases: comparison.cases, strictWins: comparison.strictWins, noRegressionCases: comparison.noRegressionCases, siSDRWins: comparison.siSDRWins, regressions: comparison.regressions }))
} else console.log(JSON.stringify({ cases: rows.length, finite: rows.every(x => x.finite), peak: Math.max(...rows.map(x => x.peak)) }))
