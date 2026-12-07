// Build the v2 development corpus without modifying any source audio.
// Original scenes are referenced in place. Event-only controls reuse clean WAVs
// and add trusted metadata markers only; proxy controls reuse no-click noisy
// speech and place a marker over a qualifying short model-speech run.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const sourceCorpusPath = resolve(REPO, 'output/transient-repair-20261106/corpus.json')
const sourceTracesPath = resolve(REPO, 'output/transient-veto-20261129/aux-traces.json')
const outDir = resolve(REPO, 'output/transient-veto-v2-20261129')
const sourceBytes = await readFile(sourceCorpusPath)
const traceBytes = await readFile(sourceTracesPath)
const sourceCorpus = JSON.parse(sourceBytes.toString('utf8'))
const traces = JSON.parse(traceBytes.toString('utf8'))
if (!Array.isArray(sourceCorpus.scenes) || !Array.isArray(traces.scenes)) throw new Error('Invalid source corpus/traces')
const sourceSha256 = createHash('sha256').update(sourceBytes).digest('hex')
const tracesSha256 = createHash('sha256').update(traceBytes).digest('hex')
const relativeSource = file => `../transient-repair-20261106/${file}`
const markerKinds = ['pointer', 'keyboard']
const fixedMarkerAts = [33_600, 115_200, 196_800, 278_400]
const controls = []

for (const scene of sourceCorpus.scenes.filter(scene => scene.kind === 'clean')) {
  controls.push({
    name: `event-only-clean-${scene.name}`,
    kind: 'event-only-clean',
    controlType: 'event-only-clean',
    clickPresent: false,
    audioUnchanged: true,
    developmentOnly: true,
    input: relativeSource(`${scene.name}-clean.wav`),
    clean: relativeSource(`${scene.name}-clean.wav`),
    model: relativeSource(`${scene.name}-model.wav`),
    hints: fixedMarkerAts.map((at, index) => ({ at, kind: markerKinds[index % markerKinds.length], trusted: true })),
    selection: { method: 'clean audio reused byte-for-byte; fixed trusted markers; no audible event added' },
  })
}

const selectedScenes = new Set()
for (const trace of traces.scenes) {
  if (trace.hints.length || trace.kind === 'clean' || selectedScenes.has(trace.scene)) continue
  const probabilities = trace.probabilities
  const labels = trace.labels
  let selected = null
  for (let start = 0; start < probabilities.length && !selected;) {
    if (probabilities[start][0] < .1) { start++; continue }
    let end = start + 1
    while (end < probabilities.length && probabilities[end][0] >= .1) end++
    const length = end - start
    const highTransient = probabilities.slice(start, end).every(frame => frame[1] >= .8)
    const speech = labels.speech.slice(start, end).some(Boolean)
    const plosive = labels.cleanTransientProxy.slice(start, end).some(Boolean)
    if (length >= 3 && length <= 6 && highTransient && (speech || plosive)) {
      selected = { start, end, length, speech, plosive }
    }
    start = end
  }
  if (!selected) continue
  selectedScenes.add(trace.scene)
  const subtype = selected.plosive ? 'plosive-proxy' : 'short-speech-proxy'
  controls.push({
    name: `${trace.scene}-hint-only-${subtype}`,
    kind: subtype,
    controlType: subtype,
    clickPresent: false,
    audioUnchanged: true,
    developmentOnly: true,
    input: relativeSource(`${trace.scene}-input.wav`),
    clean: relativeSource(`${trace.scene}-clean.wav`),
    model: relativeSource(`${trace.scene}-model.wav`),
    hints: [{ at: selected.start * 480, kind: markerKinds[controls.length % markerKinds.length], trusted: true }],
    selection: {
      method: 'first qualifying 3-6 frame speech>=0.1/all transient>=0.8 run overlapping clean speech or transient proxy',
      sourceScene: trace.scene,
      runStartFrame: selected.start,
      runEndFrame: selected.end,
      runFrames: selected.length,
      overlapsSpeech: selected.speech,
      overlapsPlosiveProxy: selected.plosive,
    },
  })
}

if (controls.filter(scene => scene.controlType === 'event-only-clean').length !== 4) throw new Error('Expected four clean event-only controls')
if (!controls.some(scene => scene.controlType === 'plosive-proxy') || !controls.some(scene => scene.controlType === 'short-speech-proxy')) {
  throw new Error('Expected both proxy control types')
}
const originalScenes = sourceCorpus.scenes.map(scene => ({
  ...scene,
  input: relativeSource(`${scene.name}-input.wav`),
  clean: relativeSource(`${scene.name}-clean.wav`),
  model: relativeSource(`${scene.name}-model.wav`),
}))
const corpus = {
  sampleRate: 48_000,
  developmentOnly: true,
  sourceCorpus: sourceCorpusPath,
  sourceCorpusSha256: sourceSha256,
  sourceTraces: sourceTracesPath,
  sourceTracesSha256: tracesSha256,
  scenes: [...originalScenes, ...controls],
}
await mkdir(outDir, { recursive: true })
await writeFile(resolve(outDir, 'corpus.json'), `${JSON.stringify(corpus, null, 2)}\n`, 'utf8')
await writeFile(resolve(outDir, 'controls.json'), `${JSON.stringify({
  sourceCorpusSha256: sourceSha256,
  sourceTracesSha256: tracesSha256,
  fixedMarkerAts,
  selectionRule: 'one first qualifying run per original no-click non-clean scene; development traces only',
  controls,
}, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({
  out: resolve(outDir, 'corpus.json'),
  originalScenes: sourceCorpus.scenes.length,
  controls: controls.length,
  totalScenes: corpus.scenes.length,
  controlTypes: Object.fromEntries([...new Set(controls.map(scene => scene.controlType))].map(type => [type, controls.filter(scene => scene.controlType === type).length])),
  sourceCorpusSha256: sourceSha256,
  sourceTracesSha256: tracesSha256,
}, null, 2))
