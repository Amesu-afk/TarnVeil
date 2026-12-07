// Measure the three SmartNet auxiliary heads on the current production ONNX.
// Uses the same multires STFT as the browser worker and existing scenes with
// known click positions. This is a development diagnostic, not a release gate.
//
// Optional full per-frame export for the offline transient-veto evaluator:
//   --include-controls       include corpus scenes without click hints
//   --scene NAME             repeat to select named scenes
//   --save-traces FILE       write probabilities and evaluation-only labels
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import * as ort from 'onnxruntime-web/wasm'
import { readWav } from './wav.mjs'
import { labelShortSpeechBursts, TRANSIENT_VETO_PROFILE } from './transient-veto.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(child.status ?? 1)
}
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { SmartNetMultiresStft, SMARTNET_BINS, SMARTNET_FINE_BINS, SMARTNET_HOP, SMARTNET_SUBFRAMES } = await import('../src/lib/audio/smartnetDsp.ts')

function parseArgs(argv) {
  const out = { includeControls: false, scenes: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (!next || next.startsWith('--')) throw new Error(`Missing value for ${arg}`)
      return next
    }
    if (arg === '--include-controls') out.includeControls = true
    else if (arg === '--scene') out.scenes.push(value())
    else if (arg === '--corpus') out.corpus = value()
    else if (arg === '--model') out.model = value()
    else if (arg === '--out') out.out = value()
    else if (arg === '--save-traces') out.saveTraces = value()
    else throw new Error(`Unknown argument: ${arg}`)
  }
  for (const key of ['corpus', 'model', 'out']) if (!out[key]) throw new Error(`Missing --${key}`)
  return out
}

const args = parseArgs(process.argv.slice(2))
const corpusPath = resolve(args.corpus)
const modelPath = resolve(args.model)
const outPath = resolve(args.out)
const tracePath = args.saveTraces ? resolve(args.saveTraces) : null
const corpusBytes = await readFile(corpusPath)
const corpusSha256 = createHash('sha256').update(corpusBytes).digest('hex')
const corpus = JSON.parse(corpusBytes.toString('utf8'))
if (!Array.isArray(corpus.scenes)) throw new Error('Invalid corpus')
const selected = new Set(args.scenes)
const scenes = corpus.scenes.filter(scene => (!selected.size || selected.has(scene.name))
  && (args.includeControls || (Array.isArray(scene.hints) && scene.hints.length > 0)))
if (!scenes.length) throw new Error('No matching scenes (use --include-controls for no-click controls)')
if (selected.size && scenes.length !== selected.size) throw new Error('One or more --scene names were not selected')

const modelBytes = await readFile(modelPath)
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')
const contractPath = modelPath.replace(/\.onnx$/i, '.json')
const contractBytes = await readFile(contractPath)
const contract = JSON.parse(contractBytes.toString('utf8'))
if (modelSha256 !== contract.sha256 || modelBytes.byteLength !== contract.bytes) throw new Error('Model does not match its sidecar contract')
ort.env.wasm.wasmPaths = pathToFileURL(resolve(client, 'node_modules/onnxruntime-web/dist') + '/').href
ort.env.wasm.numThreads = 1
ort.env.wasm.logLevel = 'error'
const session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] })
const hiddenMeta = session.inputMetadata[session.inputNames.indexOf('hidden')]
const hiddenShape = 'shape' in hiddenMeta ? hiddenMeta.shape : []
const hiddenWidth = hiddenShape.at(-1)
if (typeof hiddenWidth !== 'number') throw new Error('Model hidden width is not static')
if ([...session.inputNames].sort().join(',') !== Object.keys(contract.inputs).sort().join(',')
  || [...session.outputNames].sort().join(',') !== Object.keys(contract.outputs).sort().join(',')) {
  throw new Error('ONNX graph names do not match the sidecar contract')
}

const sigmoid = value => 1 / (1 + Math.exp(-value))
const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0
}
function auc(scores, labels) {
  const order = scores.map((_, index) => index).sort((a, b) => scores[a] - scores[b])
  const ranks = new Float64Array(scores.length)
  let at = 0
  while (at < order.length) {
    let end = at + 1
    while (end < order.length && scores[order[end]] === scores[order[at]]) end++
    const rank = (at + 1 + end) / 2
    for (let i = at; i < end; i++) ranks[order[i]] = rank
    at = end
  }
  const positives = labels.reduce((sum, value) => sum + (value ? 1 : 0), 0)
  const negatives = labels.length - positives
  if (!positives || !negatives) return null
  let positiveRanks = 0
  for (let i = 0; i < labels.length; i++) if (labels[i]) positiveRanks += ranks[i]
  return (positiveRanks - positives * (positives + 1) / 2) / (positives * negatives)
}

const rows = []
const traceScenes = []
const allSpeech = [], allClick = [], allClickOnSpeech = []
const allLogits = [[], [], []]
const EVENT_LENGTH = 2400
const PAUSE_GUARD_FRAMES = 45 // 450 ms at the 480-sample auxiliary hop.
try {
  for (const scene of scenes) {
    const inputBytes = await readFile(resolve(dirname(corpusPath), scene.input ?? `${scene.name}-input.wav`))
    const cleanBytes = await readFile(resolve(dirname(corpusPath), scene.clean ?? `${scene.name}-clean.wav`))
    const input = readWav(inputBytes)
    const clean = readWav(cleanBytes)
    if (input.sampleRate !== 48000 || clean.sampleRate !== 48000 || input.samples.length !== clean.samples.length) throw new Error(`Invalid aligned scene: ${scene.name}`)
    const grid = new SmartNetMultiresStft()
    const spectrum = new Float32Array(SMARTNET_BINS * 2)
    const fine = new Float32Array(SMARTNET_SUBFRAMES * SMARTNET_FINE_BINS * 2)
    let hidden = new Float32Array(hiddenWidth)
    let previous = new Float32Array(SMARTNET_BINS)
    const logits = []
    for (let at = 0; at < input.samples.length; at += SMARTNET_HOP) {
      const block = new Float32Array(SMARTNET_HOP)
      block.set(input.samples.subarray(at, at + SMARTNET_HOP))
      grid.analyze(block, spectrum, fine)
      const output = await session.run({
        spectrum: new ort.Tensor('float32', spectrum, [1, 1, SMARTNET_BINS, 2]),
        fine_spectrum: new ort.Tensor('float32', fine, [1, 1, SMARTNET_SUBFRAMES, SMARTNET_FINE_BINS, 2]),
        hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenWidth]),
        previous_log_magnitude: new ort.Tensor('float32', previous, [1, SMARTNET_BINS]),
      })
      hidden = output.hidden_out.data
      previous = output.log_magnitude_out.data
      const auxiliary = output.auxiliary_logits?.data
      if (!(auxiliary instanceof Float32Array) || auxiliary.length !== 3 || !auxiliary.every(Number.isFinite)) throw new Error(`Invalid auxiliary logits: ${scene.name}`)
      logits.push([sigmoid(auxiliary[0]), sigmoid(auxiliary[1]), sigmoid(auxiliary[2])])
    }

    const hintMask = new Array(logits.length).fill(false)
    for (const hint of scene.hints ?? []) {
      const first = Math.max(0, Math.floor((hint.at - 1024 + SMARTNET_HOP) / SMARTNET_HOP))
      const last = Math.min(logits.length - 1, Math.floor((hint.at + EVENT_LENGTH) / SMARTNET_HOP))
      for (let frame = first; frame <= last; frame++) hintMask[frame] = true
    }
    // Event-only controls deliberately carry trusted markers but no audible
    // click. Keep hint and click labels separate so they cannot inflate recall.
    const clickPresent = scene.clickPresent ?? (scene.hints?.length ?? 0) > 0
    const clickMask = clickPresent ? hintMask : new Array(logits.length).fill(false)
    const blocks = []
    for (let at = 0; at < clean.samples.length; at += SMARTNET_HOP) {
      let peak = 0
      for (let i = at; i < Math.min(at + SMARTNET_HOP, clean.samples.length); i++) peak = Math.max(peak, Math.abs(clean.samples[i]))
      blocks.push(peak)
    }
    while (blocks.length < logits.length) blocks.push(0)
    const speechThreshold = Math.max(1e-4, percentile(blocks, .3) * 4)
    const speechMask = blocks.map(value => value > speechThreshold)
    const transientProxyThreshold = Math.max(speechThreshold, percentile(blocks, .9) * .5)
    const cleanTransientProxy = blocks.map((value, index) => speechMask[index] && value >= transientProxyThreshold)
    const pauseMask = speechMask.map((isSpeech, index) => {
      if (isSpeech) return false
      for (let at = Math.max(0, index - PAUSE_GUARD_FRAMES); at <= Math.min(speechMask.length - 1, index + PAUSE_GUARD_FRAMES); at++) {
        if (speechMask[at]) return false
      }
      return true
    })
    const speechHeadBurst3to6 = labelShortSpeechBursts(logits, TRANSIENT_VETO_PROFILE)
    const speechFrames = speechMask.reduce((total, value) => total + (value ? 1 : 0), 0)
    const clickFrames = clickMask.reduce((total, value) => total + (value ? 1 : 0), 0)
    const hintFrames = hintMask.reduce((total, value) => total + (value ? 1 : 0), 0)
    const clickOnSpeechFrames = clickMask.reduce((total, value, index) => total + (value && speechMask[index] ? 1 : 0), 0)
    allClick.push(...clickMask)
    allSpeech.push(...speechMask)
    allClickOnSpeech.push(...clickMask.filter((_, index) => speechMask[index]))
    const sceneRows = []
    for (let head = 0; head < 3; head++) {
      const scores = logits.map(frame => frame[head])
      const onSpeech = scores.filter((_, index) => speechMask[index])
      const clickOnSpeechLabels = clickMask.filter((_, index) => speechMask[index])
      const row = {
        head: ['speech', 'transient', 'interferer'][head],
        aucClick: auc(scores, clickMask),
        aucSpeech: auc(scores, speechMask),
        aucClickGivenSpeech: auc(onSpeech, clickOnSpeechLabels),
        mean: scores.reduce((sum, value) => sum + value, 0) / scores.length,
        p50: percentile(scores, .5),
        p90: percentile(scores, .9),
        p99: percentile(scores, .99),
      }
      sceneRows.push(row)
      allLogits[head].push(...scores)
    }
    rows.push({
      scene: scene.name,
      kind: scene.kind,
      controlType: scene.controlType ?? null,
      clickPresent,
      hintEvents: scene.hints?.length ?? 0,
      clickEvents: clickPresent ? scene.hints?.length ?? 0 : 0,
      frames: logits.length,
      inputSha256: createHash('sha256').update(inputBytes).digest('hex'),
      cleanSha256: createHash('sha256').update(cleanBytes).digest('hex'),
      hintsSha256: createHash('sha256').update(JSON.stringify(scene.hints ?? [])).digest('hex'),
      speechMask: {
        method: '4 * p30(clean peak per 480-sample block), floor 1e-4',
        threshold: speechThreshold,
        speechFrames,
        nonSpeechFrames: speechMask.length - speechFrames,
        clickFrames,
        hintFrames,
        clickOnSpeechFrames,
        pauseFrames: pauseMask.reduce((total, value) => total + (value ? 1 : 0), 0),
        cleanTransientProxyThreshold: transientProxyThreshold,
        cleanTransientProxyFrames: cleanTransientProxy.reduce((total, value) => total + (value ? 1 : 0), 0),
        shortSpeechHeadBurstFrames: speechHeadBurst3to6.reduce((total, value) => total + (value ? 1 : 0), 0),
      },
      heads: sceneRows,
    })
    if (tracePath) traceScenes.push({
      scene: scene.name,
      kind: scene.kind,
      controlType: scene.controlType ?? null,
      clickPresent,
      snrDb: scene.snrDb ?? null,
      noise: scene.noise ?? null,
      hints: scene.hints ?? [],
      frames: logits.length,
      probabilities: logits,
      cleanPeak: blocks,
      labels: {
        speech: speechMask.map(Number),
        hint: hintMask.map(Number),
        click: clickMask.map(Number),
        pause: pauseMask.map(Number),
        cleanTransientProxy: cleanTransientProxy.map(Number),
        speechHeadBurst3to6: speechHeadBurst3to6.map(Number),
      },
      inputSha256: rows.at(-1).inputSha256,
      cleanSha256: rows.at(-1).cleanSha256,
      hintsSha256: rows.at(-1).hintsSha256,
    })
  }
} finally {
  await session.release()
}

const overall = allLogits.map((scores, head) => {
  const onSpeech = scores.filter((_, index) => allSpeech[index])
  return {
    head: ['speech', 'transient', 'interferer'][head],
    aucClick: auc(scores, allClick),
    aucSpeech: auc(scores, allSpeech),
    aucClickGivenSpeech: auc(onSpeech, allClickOnSpeech),
    mean: scores.reduce((sum, value) => sum + value, 0) / scores.length,
    p50: percentile(scores, .5),
    p90: percentile(scores, .9),
    p99: percentile(scores, .99),
  }
})
const report = {
  model: modelPath,
  modelSha256,
  contractPath,
  contractSha256: createHash('sha256').update(contractBytes).digest('hex'),
  auxiliaryOutputs: contract.auxiliaryOutputs,
  corpus: corpusPath,
  corpusSha256,
  includeControls: args.includeControls,
  selectedScenes: args.scenes,
  clickWindowSamples: EVENT_LENGTH,
  scenes: rows,
  overall,
  boundary: 'Current production ONNX and browser multires STFT on reused development scenes with known click positions. Not an independent holdout, listening acceptance, physical microphone or call test.',
}
await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
if (tracePath) {
  await mkdir(dirname(tracePath), { recursive: true })
  await writeFile(tracePath, `${JSON.stringify({
    schema: 'smartnet-aux-traces-v1',
    model: modelPath,
    modelSha256,
    contractSha256: report.contractSha256,
    corpus: corpusPath,
    corpusSha256,
    hop: SMARTNET_HOP,
    rate: 48_000,
    frameMs: SMARTNET_HOP / 48_000 * 1_000,
    auxiliaryOutputs: contract.auxiliaryOutputs,
    labelMethods: {
      speech: 'clean block peak > max(1e-4, 4 * p30(clean block peaks))',
      hint: 'trusted marker mask; first=floor((at-1024+480)/480), last=floor((at+2400)/480)',
      click: 'hint mask only when scene.clickPresent is true; event-only controls remain false',
      pause: 'non-speech with no speech within +/-45 auxiliary frames (450 ms)',
      cleanTransientProxy: 'speech && clean peak >= max(speech threshold, 0.5 * p90(clean peaks)); not manual plosive annotation',
      speechHeadBurst3to6: 'all frames in a contiguous speech>=0.1 run of length 3-6; non-causal annotation only',
    },
    scenes: traceScenes,
  }, null, 2)}\n`, 'utf8')
}
console.log(JSON.stringify({ out: outPath, traces: tracePath, modelSha256, scenes: rows.length, overall }, null, 2))
