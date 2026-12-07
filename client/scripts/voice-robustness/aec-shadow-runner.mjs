import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { basename, dirname, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readWav, writeWav } from '../wav.mjs'

if (process.features.typescript !== 'transform') {
  const again = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(again.status ?? 1)
}

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const OUT = resolve(REPO, process.env.AEC_SHADOW_OUTPUT ?? 'output/aec-shadow-v1-20261130-resume-4')
const PREVIOUS_OUTPUT = resolve(REPO, process.env.AEC_SHADOW_PREVIOUS_OUTPUT ?? 'output/aec-shadow-v1-20261130-resume-3')
const AUDIO = resolve(OUT, 'audio')
const PROTOCOL_PATH = resolve(OUT, 'protocol.json')
const PROTOCOL_HASH_PATH = resolve(OUT, 'protocol.sha256')
const RUN_PATH = resolve(OUT, 'run.json')
const PROGRESS_PATH = resolve(OUT, 'progress.json')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hashFile = async path => sha(await readFile(path))
const json = value => JSON.stringify(value, null, 2) + '\n'

const CORPUS_DEFINITIONS = [
  { name: 'base-development', path: 'output/voice-robustness-20261018/echo/cases.json' },
  { name: 'fast-v6', path: 'output/voice-robustness-20261018/fresh-fast-v6/echo/cases.json' },
  { name: 'chain', path: 'output/voice-chain-20261019/fresh/echo/cases.json' },
  { name: 'quiet', path: 'output/voice-quiet-20261019/fresh/echo/cases.json' },
  { name: 'residual', path: 'output/voice-residual-reference-20261021/fresh/echo/cases.json' },
  { name: 'negative-controls', path: 'output/voice-quiet-20261019/negative/cases.json' },
]

const CANDIDATE_SOURCES = [
  'aecFft.ts',
  'shared-selected-delay-return.ts',
  'shared-echo-core.ts',
  'selected-delay-return.ts',
  'reliable-delay-echo.ts',
  'reliable-delay-return.ts',
  'fast-return-echo.ts',
  'stable-return-echo.ts',
  'return-presence.ts',
  'fast-spectral-return-presence.ts',
  'reference-evidence.ts',
]

const PRODUCTION_SOURCES = [
  'smartnet.ts',
  'smartnetDsp.ts',
  'fft.ts',
  'smartnetQuietProtection.ts',
  'smartnetPauseProtection.ts',
  'smartnetPlayout.ts',
  'smartnetWorker.ts',
  'smartnetWorklet.ts',
]

const EXPERIMENT_SOURCES = [
  'aec-shadow-adapter.ts',
  'aec-shadow-current-smartnet.ts',
  'aec-shadow-runner.mjs',
  'aec-shadow-score.mjs',
  'aec-shadow-adapter.test.mjs',
  'aec-shadow-score.test.mjs',
  'aec-shadow-tsconfig.json',
  'aecFft.test.mjs',
  'checkpoint.mjs',
]

const MODEL_PATH = resolve(REPO, 'client/smartnet-assets/smartnet-v54-clicks-v1.onnx')
const MODEL_SIDECAR_PATH = resolve(REPO, 'client/smartnet-assets/smartnet-v54-clicks-v1.json')
const VAD_PATH = resolve(REPO, 'client/smartnet-assets/silero-vad-60b7ffa.onnx')

function baseCondition(condition) {
  return String(condition).replace(/-quiet$/, '')
}

function classify(scene, corpusName) {
  const condition = String(scene.condition)
  const base = baseCondition(condition)
  if (corpusName === 'negative-controls') return { group: 'speech-free', pathClass: 'room', echoPresent: true, quiet: false }
  if (base === 'no-echo') return { group: 'no-echo', pathClass: null, echoPresent: false, quiet: condition.endsWith('-quiet') }
  if (base === 'echo-disappears') return { group: 'disappears', pathClass: 'direct', echoPresent: true, quiet: condition.endsWith('-quiet') }
  if (base === 'direct-80ms' || base === 'double-talk-start') return { group: 'direct', pathClass: 'direct', echoPresent: true, quiet: condition.endsWith('-quiet') }
  if (base === 'room-240ms' || base === 'dense-room') return { group: 'room', pathClass: 'room', echoPresent: true, quiet: condition.endsWith('-quiet') }
  return { group: 'transition', pathClass: ['changing-delay', 'nonlinear-drift-900ms'].includes(base) ? 'room' : 'direct', echoPresent: true, quiet: condition.endsWith('-quiet') }
}

async function atomicWrite(path, bytes) {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temporary, bytes)
  await rename(temporary, path)
}

async function buildProtocol() {
  try {
    await readFile(PROTOCOL_PATH)
    throw new Error('Protocol is already frozen; refusing to overwrite it')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const sources = {}
  for (const name of CANDIDATE_SOURCES) sources[`client/scripts/voice-robustness/${name}`] = await hashFile(resolve(HERE, name))
  for (const name of PRODUCTION_SOURCES) sources[`client/src/lib/audio/${name}`] = await hashFile(resolve(REPO, 'client/src/lib/audio', name))
  for (const name of EXPERIMENT_SOURCES) {
    const path = name === 'checkpoint.mjs' ? resolve(HERE, name) : resolve(HERE, name)
    sources[`client/scripts/voice-robustness/${name}`] = await hashFile(path)
  }
  sources['client/scripts/wav.mjs'] = await hashFile(resolve(REPO, 'client/scripts/wav.mjs'))

  const modelBytes = await readFile(MODEL_PATH)
  const sidecarBytes = await readFile(MODEL_SIDECAR_PATH)
  const sidecar = JSON.parse(sidecarBytes.toString('utf8'))
  if (sidecar.model !== 'smartnet-v54-clicks-v1' || sidecar.file !== 'smartnet-v54-clicks-v1.onnx'
    || sidecar.sha256 !== sha(modelBytes) || sidecar.synthesis?.delaySamples !== 304
    || sidecar.auxiliaryOutputs?.['0'] !== 'speech') throw new Error('Current SmartNet sidecar contract mismatch')
  const policy = await readFile(resolve(REPO, 'client/src/lib/audio/smartnet.ts'), 'utf8')
  if (!policy.includes("export const SMARTNET_MODEL = 'smartnet-v54-clicks-v1'")
    || !policy.includes("quietProtection: 'protect12-bounded-v1', pauseSuppression: true")) {
    throw new Error('Current SmartNet production selection changed')
  }

  const corpora = []
  const allIds = new Set()
  for (const definition of CORPUS_DEFINITIONS) {
    const manifestPath = resolve(REPO, definition.path)
    const manifestBytes = await readFile(manifestPath)
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    if (!Array.isArray(manifest.cases) || !manifest.cases.length) throw new Error(`Empty corpus: ${definition.path}`)
    const cases = []
    for (const scene of manifest.cases) {
      if (allIds.has(scene.id)) throw new Error(`Duplicate development scene id: ${scene.id}`)
      allIds.add(scene.id)
      const record = { ...scene, corpus: definition.name, group: classify(scene, definition.name).group,
        pathClass: classify(scene, definition.name).pathClass, echoPresent: classify(scene, definition.name).echoPresent,
        quiet: classify(scene, definition.name).quiet, sourceHashes: {} }
      for (const field of ['input', 'reference', 'target']) {
        if (!scene[field]) throw new Error(`Missing ${field}: ${scene.id}`)
        const path = resolve(dirname(manifestPath), scene[field])
        record[field] = path
        record.sourceHashes[field] = await hashFile(path)
      }
      if (scene.echo) {
        const path = resolve(dirname(manifestPath), scene.echo)
        record.echo = path
        record.sourceHashes.echo = await hashFile(path)
      } else {
        record.echo = null
        record.sourceHashes.echo = null
      }
      const input = readWav(await readFile(record.input))
      const reference = readWav(await readFile(record.reference))
      const target = readWav(await readFile(record.target))
      if (input.sampleRate !== 48_000 || reference.sampleRate !== 48_000 || target.sampleRate !== 48_000
        || input.samples.length !== reference.samples.length || input.samples.length !== target.samples.length
        || input.samples.length % 480 !== 0 || !input.samples.every(Number.isFinite)
        || !reference.samples.every(Number.isFinite) || !target.samples.every(Number.isFinite)) {
        throw new Error(`Invalid aligned development scene: ${scene.id}`)
      }
      record.samples = input.samples.length
      record.seconds = input.samples.length / 48_000
      cases.push(record)
    }
    corpora.push({ name: definition.name, role: 'development', manifestPath, manifestSha256: sha(manifestBytes), manifestBoundary: manifest.boundary ?? null, cases })
  }

  const conditions = [...new Set(corpora.flatMap(corpus => corpus.cases.map(scene => scene.condition)))].sort()
  const protocol = {
    schema: 'aec-shadow-v1-offline-protocol-v1',
    experiment: basename(OUT),
    createdAtUtc: new Date().toISOString(),
    status: 'frozen-before-corpus-inference',
    researchOnly: true,
    productionModified: false,
    modelWeightsModified: false,
    candidate: { path: 'client/scripts/voice-robustness/shared-selected-delay-return.ts', sha256: sources['client/scripts/voice-robustness/shared-selected-delay-return.ts'], unchanged: true },
    baseline: {
      model: 'smartnet-v54-clicks-v1',
      modelPath: MODEL_PATH,
      modelSha256: sha(modelBytes),
      sidecarPath: MODEL_SIDECAR_PATH,
      sidecarSha256: sha(sidecarBytes),
      quietProtection: 'protect12-bounded-v1',
      pauseSuppression: true,
      pauseVadModel: 'silero-vad-60b7ffa',
      pauseVadPath: VAD_PATH,
      pauseVadSha256: await hashFile(VAD_PATH),
      oldV54PsaUsed: false,
    },
    clock: {
      rate: 48_000,
      hopSamples: 480,
      fixedAecBridgeSamples: 480,
      fixedAecBridgeMs: 10,
      commonPrefixSamples: 480,
      totalCompensationSamples: 960,
      smartnetSynthesisDelaySamples: 304,
      smartnetDefaultPlayoutSamples: 2352,
      offlineTailSamples: 48_000,
      compensation: 'A common 480-sample silent prefix initializes both branches; the AEC worklet queue adds its fixed 480-sample bridge. The dry baseline uses an identity bridge on the same clock. Crop exactly 960 samples after the 304-sample SmartNet synthesis delay. No target-derived alignment.',
    },
    pauseSuppression: {
      enabled: true,
      implementation: 'client/src/lib/audio/smartnetPauseProtection.ts',
      vadThreshold: .5,
      smartnetSpeechThreshold: .1,
      minimumConsecutiveSmartNetSpeechFrames: 4,
      speechHoldSamples: 15_360,
      outsideRampSamples: 240,
      floorDb: -18,
      deepProfile: false,
      vadFrameSamples48k: 1_536,
      vadInputStride: 3,
      vadFixedGain: 8,
      vadContextSamples: 64,
      replay: 'completed causal decision envelope after all evidence through the declared zero tail; realtime scheduling is not claimed',
    },
    windows: {
      echoOnly: [[3, 5.5], [14.5, 16.5]],
      doubleTalk: [6.5, 13.5],
      nearSpeechWhole: [6.5, 13.5],
      lateSpeech: [17.5, 19.5],
      disappearancePreEcho: [8, 10],
      disappearancePost: [10.5, 13.5],
      shortWindowSeconds: .1,
      shortWindowHopSeconds: .1,
      activeTargetRmsThreshold: 1e-10,
      targetSilencePeakThreshold: 1e-12,
      identityTolerance: 1e-7,
    },
    metricDefinitions: {
      fullErrorImprovementDb: '20*log10(RMS(baseline-current-smartnet-output - target) / RMS(candidate-AEC-plus-current-smartnet-output - target)); positive is better',
      regressionDb: '-fullErrorImprovementDb',
      projectedVoiceGainDb: '20*log10(abs(dot(target,output)/dot(target,target)))',
      echoOnlyErleDb: '20*log10(RMS(declared echo component) / RMS(AEC compensated output)) in target-silent windows',
      disappearanceReleaseLagSeconds: 'first post-echo-end 480-sample block whose AEC output differs from its input by at most 1e-7 for the remainder through 13.5 s, plus the fixed one-block bridge; target is not used',
      disappearancePostErleDb: '20*log10(RMS(input-target in 8..10 s) / RMS(AEC-output-target in 10.5..13.5 s)); operational residual-error ERLE because true echo is zero after disappearance',
      noiseGrowthDb: '20*log10(RMS or peak(candidate final output) / RMS or peak(baseline final output)) in every target-silent 100 ms window',
      percentile: 'nearest-rank: sorted[ceil(fraction*N)-1]',
    },
    gates: {
      noEchoRawAndFinalBitExact: true,
      nearSpeech100msErrorRegressionMaxDb: .2,
      nearSpeechWholeErrorRegressionMaxDb: .2,
      projectedVoiceGainMinDb: -1,
      doubleTalkDirectMinFullErrorImprovementDb: 15,
      doubleTalkRoomMinFullErrorImprovementDb: 10,
      echoOnlyDirectMinErleDb: 15,
      echoOnlyRoomMinErleDb: 10,
      disappearanceReleaseLagMaxSeconds: .5,
      disappearancePostErleMinDb: 20,
      noiseOnlyRmsGrowthMaxDb: .2,
      noiseOnlyPeakGrowthMaxDb: .2,
      aecP95MaxMs: 3,
      aecP99MaxMs: 5,
      smartnetP95CandidateToBaselineMaxRatio: 1.1,
      runtimeFailuresMax: 0,
    },
    mandatoryUnevaluatedGates: [
      { id: 'end-to-end-latency-and-clock-drift', label: 'Сквозной budget 2832 samples / 59 ms и clock drift <=1 sample за 10 минут', reason: 'Offline sample-clock replay does not measure a live browser/call clock.' },
      { id: 'runtime-10min-stress', label: '0 underrun/late/bypass/runtime failure за 10 минут и stress', reason: 'No realtime AudioWorklet/Worker scheduling or 10-minute live stress in this offline run.' },
      { id: 'reset-dispose-100-cycles', label: '100 reset/dispose циклов и отсутствие stale echo', reason: 'Browser node/port/worker/track lifecycle is outside this offline runner.' },
      { id: 'physical-listening', label: 'Два device-профиля и один внешний звонок с измеримым возвратом', reason: 'No physical microphone, acoustic return, external call or listening acceptance in this offline run.' },
    ],
    corpusPolicy: {
      selection: 'Complete union of six named existing development manifests: base development, Fast-v6, chain, quiet, residual and negative controls. No case subsampling.',
      finalHoldoutUsed: false,
      trainingDataUsed: false,
      excluded: [
        'output/voice-robustness-20261018/holdout',
        'output/voice-robustness-20261018/final-validation',
        'output/voice-robustness-20261018/final-codec',
        'output/voice-robustness-20261018/sender-final',
        'output/voice-quiet-click-validation-20261021',
        'all final-only/reserve packs and any path with holdout/final-validation/final-codec/sender-final',
        'historical codec/stress/paired-only manifests outside the six declared development manifests',
      ],
    },
    coverage: {
      declaredScenes: allIds.size,
      conditions,
      supported: ['direct', 'room', 'double-talk', 'disappears', 'no-echo', 'colored-noise', 'harmonic-fan', 'recorded-click-soft', 'recorded-click-strong', 'nonlinear-echo'],
      missing: [
        'standalone digital-silence scene (existing no-echo scenes still contain exact-zero pauses and whole-wave identity is checked)',
        'pure noise-only input with no echo component; available negative controls are speech-free echo+noise or nonlinear echo',
        'physical microphone/acoustic return, external call, browser/device scheduling and final holdout',
      ],
    },
    sources,
    corpora,
  }
  const bytes = Buffer.from(json(protocol))
  await mkdir(AUDIO, { recursive: true })
  let previousOutputExists = true
  let previousProgressRows = null
  try {
    await readFile(resolve(PREVIOUS_OUTPUT, 'protocol.json'))
    const previousProgress = JSON.parse(await readFile(resolve(PREVIOUS_OUTPUT, 'progress.json'), 'utf8'))
    previousProgressRows = previousProgress.rows.length
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    previousOutputExists = false
  }
  await atomicWrite(resolve(OUT, 'previous-state.json'), json({
    checkedAtUtc: new Date().toISOString(),
    previousOutput: PREVIOUS_OUTPUT,
    previousOutputExists,
    previousProgressRows,
    action: 'Preserved previous evidence; started a fresh resume directory with a new protocol hash as requested. Only hash-verified completed rows may be imported.',
  }))
  await atomicWrite(PROTOCOL_PATH, bytes)
  await atomicWrite(PROTOCOL_HASH_PATH, sha(bytes))
  await atomicWrite(resolve(OUT, 'frozen-sources.json'), json(sources))
  return { protocol, protocolSha256: sha(bytes) }
}

async function verifyProtocol() {
  const bytes = await readFile(PROTOCOL_PATH)
  const expected = (await readFile(PROTOCOL_HASH_PATH, 'utf8')).trim()
  if (sha(bytes) !== expected) throw new Error('Protocol file hash mismatch')
  const protocol = JSON.parse(bytes.toString('utf8'))
  if (protocol.status !== 'frozen-before-corpus-inference' || protocol.baseline.model !== 'smartnet-v54-clicks-v1'
    || protocol.baseline.quietProtection !== 'protect12-bounded-v1' || protocol.baseline.pauseSuppression !== true
    || protocol.baseline.oldV54PsaUsed !== false || protocol.clock.fixedAecBridgeSamples !== 480) {
    throw new Error('Protocol identity mismatch')
  }
  for (const [path, hash] of Object.entries(protocol.sources)) {
    if (await hashFile(resolve(REPO, path)) !== hash) throw new Error(`Frozen source changed: ${path}`)
  }
  for (const [path, hash] of [
    [protocol.baseline.modelPath, protocol.baseline.modelSha256],
    [protocol.baseline.sidecarPath, protocol.baseline.sidecarSha256],
    [protocol.baseline.pauseVadPath, protocol.baseline.pauseVadSha256],
  ]) if (await hashFile(path) !== hash) throw new Error(`Frozen model changed: ${path}`)
  for (const corpus of protocol.corpora) {
    if (await hashFile(corpus.manifestPath) !== corpus.manifestSha256) throw new Error(`Corpus manifest changed: ${corpus.name}`)
    for (const scene of corpus.cases) {
      for (const field of ['input', 'reference', 'target']) {
        if (await hashFile(scene[field]) !== scene.sourceHashes[field]) throw new Error(`Corpus scene changed: ${scene.id}/${field}`)
      }
      if (scene.echo && await hashFile(scene.echo) !== scene.sourceHashes.echo) throw new Error(`Corpus echo changed: ${scene.id}`)
      if (!scene.echo && scene.sourceHashes.echo !== null) throw new Error(`Corpus echo metadata changed: ${scene.id}`)
    }
  }
  return { protocol, protocolSha256: expected }
}

async function loadProgress(protocolSha256) {
  try {
    const saved = JSON.parse(await readFile(PROGRESS_PATH, 'utf8'))
    if (saved.protocolSha256 !== protocolSha256 || !Array.isArray(saved.rows)) throw new Error('Progress identity mismatch')
    const seen = new Set()
    for (const row of saved.rows) {
      if (seen.has(row.id)) throw new Error(`Duplicate progress row: ${row.id}`)
      seen.add(row.id)
      for (const [name, hash] of Object.entries(row.files ?? {})) {
        if (await hashFile(resolve(AUDIO, name)) !== hash) throw new Error(`Progress audio changed: ${name}`)
      }
    }
    return saved.rows
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function saveProgress(protocolSha256, rows) {
  await atomicWrite(PROGRESS_PATH, json({ protocolSha256, rows }))
}

async function importVerifiedProgress(protocol, protocolSha256) {
  const importArgument = process.env.AEC_SHADOW_IMPORT_PROGRESS
  if (!importArgument) return []
  const previousRoot = resolve(REPO, importArgument)
  const previousProtocolBytes = await readFile(resolve(previousRoot, 'protocol.json'))
  const previousProtocolHash = (await readFile(resolve(previousRoot, 'protocol.sha256'), 'utf8')).trim()
  if (sha(previousProtocolBytes) !== previousProtocolHash) throw new Error('Previous protocol hash mismatch')
  const previousProtocol = JSON.parse(previousProtocolBytes.toString('utf8'))
  const criticalPaths = [
    ...CANDIDATE_SOURCES.map(name => `client/scripts/voice-robustness/${name}`),
    ...PRODUCTION_SOURCES.map(name => `client/src/lib/audio/${name}`),
    'client/scripts/voice-robustness/aec-shadow-adapter.ts',
    'client/scripts/voice-robustness/aec-shadow-current-smartnet.ts',
    'client/scripts/voice-robustness/checkpoint.mjs',
    'client/scripts/wav.mjs',
  ]
  for (const path of criticalPaths) {
    if (previousProtocol.sources[path] !== protocol.sources[path]) throw new Error(`Inference-critical source changed: ${path}`)
  }
  if (previousProtocol.baseline.modelSha256 !== protocol.baseline.modelSha256
    || previousProtocol.baseline.sidecarSha256 !== protocol.baseline.sidecarSha256
    || previousProtocol.baseline.pauseVadSha256 !== protocol.baseline.pauseVadSha256) {
    throw new Error('Inference-critical model/sidecar/VAD changed')
  }
  const previousProgress = JSON.parse(await readFile(resolve(previousRoot, 'progress.json'), 'utf8'))
  if (previousProgress.protocolSha256 !== previousProtocolHash) throw new Error('Previous progress/protocol mismatch')
  const sceneMap = new Map(protocol.corpora.flatMap(corpus => corpus.cases).map(scene => [scene.id, scene]))
  const imported = [], skipped = []
  for (const row of previousProgress.rows) {
    const scene = sceneMap.get(row.id)
    if (!scene || row.runtimeFailure) { skipped.push({ id: row.id, reason: 'missing scene or runtime failure' }); continue }
    if (row.inputSha256 !== scene.sourceHashes.input || row.referenceSha256 !== scene.sourceHashes.reference
      || row.targetSha256 !== scene.sourceHashes.target || row.echoSha256 !== scene.sourceHashes.echo) {
      throw new Error(`Previous row source identity changed: ${row.id}`)
    }
    const required = [`${row.id}--aec.wav`, `${row.id}--baseline.wav`, `${row.id}--candidate.wav`]
    for (const name of required) {
      const expected = row.files?.[name]
      if (!expected) throw new Error(`Previous row is incomplete: ${row.id}/${name}`)
      const source = resolve(previousRoot, 'audio', name)
      if (await hashFile(source) !== expected) throw new Error(`Previous audio hash mismatch: ${row.id}/${name}`)
      await copyFile(source, resolve(AUDIO, name))
    }
    imported.push(row)
  }
  await atomicWrite(resolve(OUT, 'imported-progress.json'), json({
    importedAtUtc: new Date().toISOString(),
    previousOutput: previousRoot,
    previousProtocolSha256: previousProtocolHash,
    newProtocolSha256: protocolSha256,
    inferenceCriticalSourcesMatch: true,
    importedRows: imported.length,
    importedIds: imported.map(row => row.id),
    skipped,
    action: 'Copied hash-verified completed WAV files and checkpoint rows; previous evidence was not modified.',
  }))
  return imported
}

async function runExperiment() {
  const { protocol, protocolSha256 } = await verifyProtocol()
  const { AecShadowAdapter, AEC_SHADOW_BRIDGE_SAMPLES, AEC_SHADOW_COMMON_PREFIX_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_HOP } = await import('./aec-shadow-adapter.ts')
  const { configureShadowRuntime, createShadowSessions, renderCurrentSmartNet } = await import('./aec-shadow-current-smartnet.ts')
  configureShadowRuntime(pathToFileURL(resolve(REPO, 'client/node_modules/onnxruntime-web/dist') + sep).href)
  const sessions = await createShadowSessions(await readFile(MODEL_PATH), await readFile(VAD_PATH))
  const scenes = protocol.corpora.flatMap(corpus => corpus.cases)
  let rows = await loadProgress(protocolSha256)
  if (!rows.length) {
    rows = await importVerifiedProgress(protocol, protocolSha256)
    if (rows.length) await saveProgress(protocolSha256, rows)
  }
  const done = new Map(rows.map(row => [row.id, row]))
  const failures = []
  try {
    for (const scene of scenes) {
      if (done.has(scene.id)) {
        const row = done.get(scene.id)
        if (row.runtimeFailure) failures.push({ id: scene.id, error: row.runtimeFailure })
        console.log(json({ id: scene.id, resumed: true }))
        continue
      }
      try {
        const inputBytes = await readFile(scene.input)
        const referenceBytes = await readFile(scene.reference)
        if (sha(inputBytes) !== scene.sourceHashes.input || sha(referenceBytes) !== scene.sourceHashes.reference) throw new Error('Scene changed after preflight')
        const input = readWav(inputBytes)
        const reference = readWav(referenceBytes)
        const streamLength = input.samples.length + 3 * AEC_SHADOW_BRIDGE_SAMPLES
        const dry = new Float32Array(streamLength)
        const ref = new Float32Array(streamLength)
        const baselineInput = new Float32Array(streamLength)
        dry.set(input.samples, AEC_SHADOW_COMMON_PREFIX_SAMPLES)
        ref.set(reference.samples, AEC_SHADOW_COMMON_PREFIX_SAMPLES)
        // Identity AEC bridge on the baseline branch: same common prefix and
        // same 480-sample queue as the candidate, without echo subtraction.
        baselineInput.set(input.samples, AEC_SHADOW_COMPENSATION_SAMPLES)
        const aecOutput = new Float32Array(streamLength)
        const adapter = new AecShadowAdapter()
        for (let at = 0; at < streamLength; at += AEC_SHADOW_HOP) {
          adapter.process(ref.subarray(at, at + AEC_SHADOW_HOP), dry.subarray(at, at + AEC_SHADOW_HOP), aecOutput.subarray(at, at + AEC_SHADOW_HOP))
        }
        const aecStats = adapter.stats()
        if (aecStats.state !== 'active') throw new Error(`AEC candidate state: ${aecStats.state}`)
        const baselineRender = await renderCurrentSmartNet(baselineInput, sessions.smartnet, sessions.vad)
        const candidateRender = await renderCurrentSmartNet(aecOutput, sessions.smartnet, sessions.vad)
        const aecNear = aecOutput.subarray(AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES + input.samples.length)
        const baseline = baselineRender.samples.subarray(AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES + input.samples.length)
        const candidate = candidateRender.samples.subarray(AEC_SHADOW_COMPENSATION_SAMPLES, AEC_SHADOW_COMPENSATION_SAMPLES + input.samples.length)
        if (!aecNear.every(Number.isFinite) || !baseline.every(Number.isFinite) || !candidate.every(Number.isFinite)) throw new Error('Non-finite shadow output')
        const files = {}
        for (const [suffix, samples] of [['aec', aecNear], ['baseline', baseline], ['candidate', candidate]]) {
          const name = `${scene.id}--${suffix}.wav`
          const bytes = writeWav(samples, 48_000)
          await atomicWrite(resolve(AUDIO, name), bytes)
          files[name] = sha(bytes)
        }
        const { samples: _baselineSamples, ...baselineSmartnet } = baselineRender
        const { samples: _candidateSamples, ...candidateSmartnet } = candidateRender
        const row = {
          id: scene.id,
          corpus: scene.corpus,
          condition: scene.condition,
          group: scene.group,
          pathClass: scene.pathClass,
          echoPresent: scene.echoPresent,
          quiet: scene.quiet,
          samples: scene.samples,
          seconds: scene.seconds,
          inputSha256: scene.sourceHashes.input,
          referenceSha256: scene.sourceHashes.reference,
          targetSha256: scene.sourceHashes.target,
          echoSha256: scene.sourceHashes.echo,
          runtimeFailure: null,
          files,
          aec: aecStats,
          baselineSmartnet,
          candidateSmartnet,
        }
        rows.push(row)
        await saveProgress(protocolSha256, rows)
        console.log(json({ id: scene.id, condition: scene.condition, aecP95Ms: aecStats.p95Ms, aecP99Ms: aecStats.p99Ms,
          baselineP95Ms: baselineRender.inferenceP95Ms, candidateP95Ms: candidateRender.inferenceP95Ms }))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const row = { id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group,
          pathClass: scene.pathClass, echoPresent: scene.echoPresent, quiet: scene.quiet, samples: scene.samples,
          seconds: scene.seconds, inputSha256: scene.sourceHashes.input, referenceSha256: scene.sourceHashes.reference,
          targetSha256: scene.sourceHashes.target, echoSha256: scene.sourceHashes.echo, runtimeFailure: message, files: {} }
        rows.push(row)
        failures.push({ id: scene.id, error: message })
        await saveProgress(protocolSha256, rows)
        console.error(json({ id: scene.id, runtimeFailure: message }))
      }
    }
  } finally {
    await sessions.smartnet.release()
    await sessions.vad.release()
  }
  const complete = rows.length === scenes.length && rows.every(row => row.runtimeFailure === null)
  const aecP95 = rows.filter(row => row.aec).map(row => row.aec.p95Ms)
  const aecP99 = rows.filter(row => row.aec).map(row => row.aec.p99Ms)
  const ratios = rows.filter(row => row.baselineSmartnet && row.candidateSmartnet)
    .map(row => row.candidateSmartnet.inferenceP95Ms / row.baselineSmartnet.inferenceP95Ms)
  const run = {
    schema: 'aec-shadow-v1-offline-run-v1',
    experiment: protocol.experiment,
    protocolSha256,
    complete,
    createdAtUtc: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    model: protocol.baseline.model,
    modelSha256: protocol.baseline.modelSha256,
    candidateSha256: protocol.candidate.sha256,
    quietProtection: protocol.baseline.quietProtection,
    pauseSuppression: true,
    fixedAecBridgeSamples: 480,
    commonPrefixSamples: 480,
    totalCompensationSamples: 960,
    scenes: scenes.length,
    rows,
    failures,
    timingSummary: {
      aecWorstSceneP95Ms: aecP95.length ? Math.max(...aecP95) : null,
      aecWorstSceneP99Ms: aecP99.length ? Math.max(...aecP99) : null,
      smartnetP95RatioMedian: ratios.length ? ratios.slice().sort((a, b) => a - b)[Math.floor(ratios.length / 2)] : null,
      smartnetP95RatioMax: ratios.length ? Math.max(...ratios) : null,
    },
    boundary: 'Offline current SmartNet neural stage plus completed pause envelope. Common 480-sample prefix plus fixed 480-sample AEC/identity bridge gives 960-sample compensation; SmartNet synthesis alignment is 304 samples; one-second zero tail. No target is read by inference. No realtime Worklet/Worker scheduling, codec, network, physical microphone, native capture AEC, external call or final holdout.',
  }
  await atomicWrite(RUN_PATH, json(run))
  console.log(json({ complete, scenes: scenes.length, failures: failures.length, timingSummary: run.timingSummary }))
  if (!complete) process.exitCode = 2
}

async function main() {
  const mode = process.argv[2]
  if (mode === 'prepare') {
    const { protocol, protocolSha256 } = await buildProtocol()
    console.log(json({ protocolSha256, scenes: protocol.coverage.declaredScenes, corpora: protocol.corpora.map(corpus => ({ name: corpus.name, cases: corpus.cases.length })), missing: protocol.coverage.missing }))
    return
  }
  if (mode === 'run') return runExperiment()
  throw new Error('Usage: node aec-shadow-runner.mjs prepare|run')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
