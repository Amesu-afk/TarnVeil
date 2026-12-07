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
const OUT = resolve(REPO, process.env.AEC_SHADOW_V2_OUTPUT ?? 'output/aec-shadow-v2-20261130')
const V1_OUT = resolve(REPO, process.env.AEC_SHADOW_V1_OUTPUT ?? 'output/aec-shadow-v1-20261130-resume-4')
const AUDIO = resolve(OUT, 'audio')
const ABLATION_AUDIO = resolve(OUT, 'ablation-audio')
const EVIDENCE = resolve(OUT, 'evidence')
const PROTOCOL_PATH = resolve(OUT, 'protocol.json')
const PROTOCOL_HASH_PATH = resolve(OUT, 'protocol.sha256')
const RUN_PATH = resolve(OUT, 'run.json')
const PROGRESS_PATH = resolve(OUT, 'progress.json')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hashFile = async path => sha(await readFile(path))
const json = value => JSON.stringify(value, null, 2) + '\n'

const CANDIDATE_SOURCES = [
  'aecFft.ts',
  'shared-selected-delay-return-v2.ts',
  'shared-echo-core.ts',
  'selected-delay-return.ts',
  'reliable-delay-echo.ts',
  'reliable-delay-return.ts',
  'fast-return-echo.ts',
  'stable-return-echo.ts',
  'return-presence.ts',
  'fast-spectral-return-presence.ts',
  'reference-evidence.ts',
  'aec-cold-start-policy.ts',
  'residual-speech-protection-v2.ts',
  'echo-restoration-v2.ts',
  'aec-shadow-adapter-v2.ts',
  'aec-shadow-current-smartnet-v2.ts',
  'aec-shadow-current-smartnet.ts',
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
  'aec-shadow-v2-runner.mjs',
  'aec-shadow-v2-score.mjs',
  'aec-shadow-v2-tsconfig.json',
  'aec-shadow-score.mjs',
  'aec-shadow-adapter-v2.test.mjs',
  'aec-shadow-current-smartnet-v2.test.mjs',
  'shared-selected-delay-return-v2.test.mjs',
  'echo-restoration-v2.test.mjs',
  'checkpoint.mjs',
]

const PRESERVED_OPTIMIZED_SOURCES = [
  'shared-selected-delay-return-optimized.ts',
  'aecFft-optimized.ts',
]

const MODEL_PATH = resolve(REPO, 'client/smartnet-assets/smartnet-v54-clicks-v1.onnx')
const MODEL_SIDECAR_PATH = resolve(REPO, 'client/smartnet-assets/smartnet-v54-clicks-v1.json')
const VAD_PATH = resolve(REPO, 'client/smartnet-assets/silero-vad-60b7ffa.onnx')

const ABLATION_SCENE_IDS = [
  'p252-from-p253-direct-80ms',
  'p252-from-p253-room-240ms',
  'p252-from-p253-changing-delay',
  'p254-from-p252-direct-80ms',
  'p254-from-p252-room-240ms',
  'p254-from-p252-changing-delay',
  'p255-from-p256-no-echo',
  'p252-from-p253-echo-disappears',
  'p258-from-p259-direct-80ms-quiet',
  'p261-from-p262-room-240ms-quiet',
  'colored-noise',
  'recorded-click-strong',
]

const ABLATION_VARIANTS = [
  { id: 'restoration-off', alpha: null, coldLock: true, sidechain: false },
  { id: 'alpha-0', alpha: 0, coldLock: true, sidechain: true },
  { id: 'alpha-0.5', alpha: .5, coldLock: true, sidechain: true },
  { id: 'alpha-0.9', alpha: .9, coldLock: true, sidechain: true },
  { id: 'alpha-1', alpha: 1, coldLock: true, sidechain: true },
  { id: 'cold-lock-off', alpha: .9, coldLock: false, sidechain: true },
]

function percentile(sorted, fraction) {
  if (!sorted.length) return null
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)]
}

async function atomicWrite(path, bytes) {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temporary, bytes)
  await rename(temporary, path)
}

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

function assertDevelopmentOnly(protocol) {
  if (protocol.coverage.declaredScenes !== 123) throw new Error(`Expected 123 frozen development scenes, got ${protocol.coverage.declaredScenes}`)
  if (protocol.corpusPolicy.finalHoldoutUsed !== false) throw new Error('V1 protocol unexpectedly used final holdout')
  const forbidden = /(?:^|[\\/])(?:holdout|final-validation|final-codec|sender-final)(?:[\\/]|$)/i
  for (const corpus of protocol.corpora) {
    if (!corpus.manifestPath || forbidden.test(corpus.manifestPath)) throw new Error(`Forbidden corpus path: ${corpus.manifestPath}`)
    for (const scene of corpus.cases) {
      for (const field of ['input', 'reference', 'target', 'echo']) {
        if (scene[field] && forbidden.test(scene[field])) throw new Error(`Final holdout path referenced: ${scene.id}/${field}`)
      }
    }
  }
}

async function readAndVerifyV1Protocol() {
  const bytes = await readFile(resolve(V1_OUT, 'protocol.json'))
  const expected = (await readFile(resolve(V1_OUT, 'protocol.sha256'), 'utf8')).trim()
  if (sha(bytes) !== expected) throw new Error('V1 protocol hash mismatch')
  const protocol = JSON.parse(bytes.toString('utf8'))
  if (protocol.schema !== 'aec-shadow-v1-offline-protocol-v1') throw new Error('Unexpected V1 protocol schema')
  assertDevelopmentOnly(protocol)
  return { protocol, protocolSha256: expected, protocolBytes: bytes }
}

async function verifyCorpora(corpora) {
  const ids = new Set()
  for (const corpus of corpora) {
    if (await hashFile(corpus.manifestPath) !== corpus.manifestSha256) throw new Error(`Corpus manifest changed: ${corpus.name}`)
    for (const scene of corpus.cases) {
      if (ids.has(scene.id)) throw new Error(`Duplicate scene id: ${scene.id}`)
      ids.add(scene.id)
      for (const field of ['input', 'reference', 'target']) {
        if (await hashFile(scene[field]) !== scene.sourceHashes[field]) throw new Error(`Corpus source changed: ${scene.id}/${field}`)
      }
      if (scene.echo) {
        if (await hashFile(scene.echo) !== scene.sourceHashes.echo) throw new Error(`Corpus echo changed: ${scene.id}`)
      } else if (scene.sourceHashes.echo !== null) throw new Error(`Corpus echo metadata changed: ${scene.id}`)
      const input = readWav(await readFile(scene.input))
      const reference = readWav(await readFile(scene.reference))
      const target = readWav(await readFile(scene.target))
      if (input.sampleRate !== 48_000 || reference.sampleRate !== 48_000 || target.sampleRate !== 48_000
        || input.samples.length !== reference.samples.length || input.samples.length !== target.samples.length
        || input.samples.length !== scene.samples || input.samples.length % 480 !== 0
        || !input.samples.every(Number.isFinite) || !reference.samples.every(Number.isFinite) || !target.samples.every(Number.isFinite)) {
        throw new Error(`Invalid aligned development scene: ${scene.id}`)
      }
    }
  }
  if (ids.size !== 123) throw new Error(`Expected 123 unique development scenes, got ${ids.size}`)
  for (const id of ABLATION_SCENE_IDS) if (!ids.has(id)) throw new Error(`Predeclared ablation scene missing: ${id}`)
}

async function buildProtocol() {
  try {
    await readFile(PROTOCOL_PATH)
    throw new Error('Protocol is already frozen; refusing to overwrite it')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const v1 = await readAndVerifyV1Protocol()
  await verifyCorpora(v1.protocol.corpora)
  const sources = {}
  for (const name of CANDIDATE_SOURCES) sources[`client/scripts/voice-robustness/${name}`] = await hashFile(resolve(HERE, name))
  for (const name of PRODUCTION_SOURCES) sources[`client/src/lib/audio/${name}`] = await hashFile(resolve(REPO, 'client/src/lib/audio', name))
  for (const name of EXPERIMENT_SOURCES) sources[`client/scripts/voice-robustness/${name}`] = await hashFile(resolve(HERE, name))
  sources['client/scripts/wav.mjs'] = await hashFile(resolve(REPO, 'client/scripts/wav.mjs'))
  sources['docs/smartnet-aec-shadow-v2.md'] = await hashFile(resolve(REPO, 'docs/smartnet-aec-shadow-v2.md'))

  const preservedOptimizedSources = {}
  for (const name of PRESERVED_OPTIMIZED_SOURCES) {
    preservedOptimizedSources[`client/scripts/voice-robustness/${name}`] = await hashFile(resolve(HERE, name))
  }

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

  const protocol = {
    schema: 'aec-shadow-v2-offline-protocol-v1',
    experiment: basename(OUT),
    createdAtUtc: new Date().toISOString(),
    status: 'frozen-before-corpus-inference',
    researchOnly: true,
    productionModified: false,
    modelWeightsModified: false,
    finalHoldoutUsed: false,
    candidate: {
      path: 'client/scripts/voice-robustness/shared-selected-delay-return-v2.ts',
      sha256: sources['client/scripts/voice-robustness/shared-selected-delay-return-v2.ts'],
      cpuImplementation: 'current-policy-v2-unoptimized',
    },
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
      sidechainChannels: ['aec', 'rawMic', 'reference'],
      compensation: 'A common 480-sample silent prefix initializes both branches. AecShadowAdapterV2 delays AEC, raw mic, reference and evidence by one fixed 480-sample bridge. The dry baseline uses an identity bridge on the same clock. Crop exactly 960 samples. No target-derived alignment.',
    },
    restoration: {
      enabledInMainCandidate: true,
      alpha: .9,
      synthesisAlignmentSamples: 304,
      attackBlocks: 2,
      releaseBlocks: 4,
      zeroAuthorityForAllZeroAecBlock: true,
      implementation: 'client/scripts/voice-robustness/echo-restoration-v2.ts',
    },
    pauseSuppression: v1.protocol.pauseSuppression,
    windows: v1.protocol.windows,
    metricDefinitions: v1.protocol.metricDefinitions,
    gates: v1.protocol.gates,
    mandatoryUnevaluatedGates: v1.protocol.mandatoryUnevaluatedGates,
    corpusPolicy: v1.protocol.corpusPolicy,
    coverage: v1.protocol.coverage,
    ablationPlan: {
      declaredBeforeInference: true,
      selection: 'Fixed 12-scene development subset covering p252/p254 cold direct/room/transition, no-echo identity, disappearance, quiet direct/room and two negative controls. No result-dependent selection.',
      sceneIds: ABLATION_SCENE_IDS,
      variants: ABLATION_VARIANTS,
      runtimeAblationMechanism: {
        restorationOff: 'Omit the sidechain from renderCurrentSmartNetV2.',
        alpha: 'Harness-only temporary replacement of EchoRestorationV2.prototype.blend; all eligibility, guard, envelope and all-zero logic remains the frozen v2 implementation. Alpha 0 leaves samples untouched but retains authoritative all-zero handling.',
        coldLockOff: 'Harness-only temporary replacement of ColdStartPolicy.prototype.startColdLock that calls the frozen implementation and immediately clears locked; cold acquisition and all other policy logic remain enabled.',
        patchLifetime: 'Each patch is installed only around its ablation render/AEC pass and restored in finally. Main inference is never patched.',
      },
      acceptanceUse: 'Diagnostic only; ablation results cannot weaken or replace any main gate.',
    },
    cpuAcceptance: {
      currentPolicy: 'measured-by-main-scene-adapter-stats-and-dedicated-benchmark',
      optimizedV2: 'NOT-EVALUATED',
      optimizedReason: 'No CPU-optimized drop-in for policy v2 with sample/counter parity was frozen or used. Existing optimized files are preserved read-only and are not evidence for v2 acceptance.',
    },
    v1Comparison: {
      output: V1_OUT,
      protocolSha256: v1.protocolSha256,
      summarySha256: await hashFile(resolve(V1_OUT, 'summary.json')),
      runSha256: await hashFile(resolve(V1_OUT, 'run.json')),
      perSceneMetricsSha256: await hashFile(resolve(V1_OUT, 'per-scene-metrics.json')),
    },
    preservation: {
      v1SourcesReadOnly: true,
      v1ArtifactsReadOnly: true,
      browserHarnessReadOnly: true,
      optimizedCandidateFilesReadOnly: true,
      optimizedSources: preservedOptimizedSources,
    },
    sources,
    corpora: v1.protocol.corpora,
  }

  const bytes = Buffer.from(json(protocol))
  await mkdir(AUDIO, { recursive: true })
  await mkdir(ABLATION_AUDIO, { recursive: true })
  await mkdir(EVIDENCE, { recursive: true })
  await atomicWrite(PROTOCOL_PATH, bytes)
  await atomicWrite(PROTOCOL_HASH_PATH, sha(bytes) + '\n')
  await atomicWrite(resolve(OUT, 'frozen-sources.json'), json(sources))
  await atomicWrite(resolve(OUT, 'ablation-plan.json'), json(protocol.ablationPlan))
  return { protocol, protocolSha256: sha(bytes) }
}

async function verifyProtocol() {
  const bytes = await readFile(PROTOCOL_PATH)
  const expected = (await readFile(PROTOCOL_HASH_PATH, 'utf8')).trim()
  if (sha(bytes) !== expected) throw new Error('Protocol file hash mismatch')
  const protocol = JSON.parse(bytes.toString('utf8'))
  if (protocol.schema !== 'aec-shadow-v2-offline-protocol-v1' || protocol.status !== 'frozen-before-corpus-inference'
    || protocol.baseline.model !== 'smartnet-v54-clicks-v1' || protocol.baseline.quietProtection !== 'protect12-bounded-v1'
    || protocol.baseline.pauseSuppression !== true || protocol.clock.fixedAecBridgeSamples !== 480
    || protocol.clock.totalCompensationSamples !== 960 || protocol.restoration.alpha !== .9
    || protocol.cpuAcceptance.optimizedV2 !== 'NOT-EVALUATED') {
    throw new Error('Protocol identity mismatch')
  }
  assertDevelopmentOnly(protocol)
  for (const [path, hash] of Object.entries(protocol.sources)) {
    if (await hashFile(resolve(REPO, path)) !== hash) throw new Error(`Frozen source changed: ${path}`)
  }
  for (const [path, hash] of Object.entries(protocol.preservation.optimizedSources)) {
    if (await hashFile(resolve(REPO, path)) !== hash) throw new Error(`Preserved optimized source changed: ${path}`)
  }
  for (const [path, hash] of [
    [protocol.baseline.modelPath, protocol.baseline.modelSha256],
    [protocol.baseline.sidecarPath, protocol.baseline.sidecarSha256],
    [protocol.baseline.pauseVadPath, protocol.baseline.pauseVadSha256],
  ]) if (await hashFile(path) !== hash) throw new Error(`Frozen model changed: ${path}`)
  await verifyCorpora(protocol.corpora)
  const v1 = await readAndVerifyV1Protocol()
  if (v1.protocolSha256 !== protocol.v1Comparison.protocolSha256) throw new Error('V1 comparison protocol changed')
  return { protocol, protocolSha256: expected }
}

async function loadProgress(protocolSha256) {
  try {
    const saved = await loadJson(PROGRESS_PATH)
    if (saved.protocolSha256 !== protocolSha256 || !Array.isArray(saved.rows)) throw new Error('Progress identity mismatch')
    const seen = new Set()
    for (const row of saved.rows) {
      if (seen.has(row.id)) throw new Error(`Duplicate progress row: ${row.id}`)
      seen.add(row.id)
      for (const [name, hash] of Object.entries(row.files ?? {})) {
        if (await hashFile(resolve(AUDIO, name)) !== hash) throw new Error(`Progress audio changed: ${name}`)
      }
      if (row.evidenceSha256 && await hashFile(resolve(EVIDENCE, row.evidenceFile)) !== row.evidenceSha256) {
        throw new Error(`Progress evidence changed: ${row.id}`)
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

function makeStreams(input, reference, Constants) {
  const streamLength = input.length + 3 * Constants.BRIDGE
  const dry = new Float32Array(streamLength)
  const ref = new Float32Array(streamLength)
  const baselineInput = new Float32Array(streamLength)
  dry.set(input, Constants.PREFIX)
  ref.set(reference, Constants.PREFIX)
  baselineInput.set(input, Constants.COMPENSATION)
  return { streamLength, dry, ref, baselineInput }
}

function processAec(adapter, dry, ref, Constants) {
  const blocks = dry.length / Constants.HOP
  const aec = new Float32Array(dry.length)
  const rawMic = new Float32Array(dry.length)
  const reference = new Float32Array(dry.length)
  const evidence = new Array(blocks)
  const rawBlock = new Float32Array(Constants.HOP)
  const referenceBlock = new Float32Array(Constants.HOP)
  for (let block = 0; block < blocks; block++) {
    const at = block * Constants.HOP
    evidence[block] = adapter.process(ref.subarray(at, at + Constants.HOP), dry.subarray(at, at + Constants.HOP),
      aec.subarray(at, at + Constants.HOP), { rawMic: rawBlock, reference: referenceBlock })
    rawMic.set(rawBlock, at)
    reference.set(referenceBlock, at)
  }
  return { aec, rawMic, reference, evidence }
}

async function saveMainAudio(scene, aecNear, rawNear, referenceNear, baseline, candidate) {
  const files = {}
  for (const [suffix, samples] of [
    ['aec', aecNear], ['raw-mic', rawNear], ['reference', referenceNear], ['baseline', baseline], ['candidate', candidate],
  ]) {
    const name = `${scene.id}--${suffix}.wav`
    const bytes = writeWav(samples, 48_000)
    await atomicWrite(resolve(AUDIO, name), bytes)
    files[name] = sha(bytes)
  }
  return files
}

async function runExperiment() {
  const { protocol, protocolSha256 } = await verifyProtocol()
  const {
    AecShadowAdapterV2, AEC_SHADOW_V2_BRIDGE_SAMPLES: BRIDGE, AEC_SHADOW_V2_COMMON_PREFIX_SAMPLES: PREFIX,
    AEC_SHADOW_V2_COMPENSATION_SAMPLES: COMPENSATION, AEC_SHADOW_V2_HOP: HOP,
  } = await import('./aec-shadow-adapter-v2.ts')
  const { configureShadowRuntime, createShadowSessions, renderCurrentSmartNetV2 } = await import('./aec-shadow-current-smartnet-v2.ts')
  const Constants = { BRIDGE, PREFIX, COMPENSATION, HOP }
  configureShadowRuntime(pathToFileURL(resolve(REPO, 'client/node_modules/onnxruntime-web/dist') + sep).href)
  const sessions = await createShadowSessions(await readFile(MODEL_PATH), await readFile(VAD_PATH))
  const scenes = protocol.corpora.flatMap(corpus => corpus.cases)
  let rows = await loadProgress(protocolSha256)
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
        if (sha(inputBytes) !== scene.sourceHashes.input || sha(referenceBytes) !== scene.sourceHashes.reference) {
          throw new Error('Scene changed after preflight')
        }
        const input = readWav(inputBytes).samples
        const reference = readWav(referenceBytes).samples
        const { dry, ref, baselineInput } = makeStreams(input, reference, Constants)
        const adapter = new AecShadowAdapterV2()
        let processed, aecStats
        try {
          processed = processAec(adapter, dry, ref, Constants)
          aecStats = adapter.stats()
        } finally { adapter.dispose() }
        if (aecStats.state !== 'active') throw new Error(`AEC candidate state: ${aecStats.state}`)
        const baselineRender = await renderCurrentSmartNetV2(baselineInput, sessions.smartnet, sessions.vad)
        const candidateRender = await renderCurrentSmartNetV2(processed.aec, sessions.smartnet, sessions.vad, {
          aec: processed.aec, rawMic: processed.rawMic, reference: processed.reference, evidence: processed.evidence,
        })
        const aecNear = processed.aec.subarray(COMPENSATION, COMPENSATION + input.length)
        const rawNear = processed.rawMic.subarray(COMPENSATION, COMPENSATION + input.length)
        const referenceNear = processed.reference.subarray(COMPENSATION, COMPENSATION + input.length)
        const baseline = baselineRender.samples.subarray(COMPENSATION, COMPENSATION + input.length)
        const candidate = candidateRender.samples.subarray(COMPENSATION, COMPENSATION + input.length)
        if (![aecNear, rawNear, referenceNear, baseline, candidate].every(samples => samples.every(Number.isFinite))) {
          throw new Error('Non-finite shadow output')
        }
        const rawMicBitExact = rawNear.every((value, index) => Object.is(value, input[index]))
        const referenceBitExact = referenceNear.every((value, index) => Object.is(value, reference[index]))
        if (!rawMicBitExact || !referenceBitExact) throw new Error('3-channel sidechain bridge is not sample exact')
        const files = await saveMainAudio(scene, aecNear, rawNear, referenceNear, baseline, candidate)
        const evidenceFile = `${scene.id}.json`
        const evidenceBytes = Buffer.from(json({ id: scene.id, bridgeSamples: BRIDGE, blocks: processed.evidence.length, evidence: processed.evidence }))
        await atomicWrite(resolve(EVIDENCE, evidenceFile), evidenceBytes)
        const { samples: _baselineSamples, ...baselineSmartnet } = baselineRender
        const { samples: _candidateSamples, ...candidateSmartnet } = candidateRender
        const row = {
          id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
          echoPresent: scene.echoPresent, quiet: scene.quiet, samples: scene.samples, seconds: scene.seconds,
          inputSha256: scene.sourceHashes.input, referenceSha256: scene.sourceHashes.reference,
          targetSha256: scene.sourceHashes.target, echoSha256: scene.sourceHashes.echo,
          runtimeFailure: null, files, evidenceFile, evidenceSha256: sha(evidenceBytes),
          sidechainIntegrity: { channels: ['aec', 'rawMic', 'reference'], bridgeSamples: BRIDGE,
            rawMicBitExact, referenceBitExact, evidenceBlocks: processed.evidence.length,
            restorationAlignmentSamples: candidateRender.synthesisDelaySamples },
          aec: aecStats, baselineSmartnet, candidateSmartnet,
        }
        rows.push(row)
        await saveProgress(protocolSha256, rows)
        console.log(json({ id: scene.id, condition: scene.condition, aecP95Ms: aecStats.p95Ms, aecP99Ms: aecStats.p99Ms,
          baselineP95Ms: baselineRender.inferenceP95Ms, candidateP95Ms: candidateRender.inferenceP95Ms,
          restoration: candidateRender.restoration }))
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
  const valid = rows.filter(row => !row.runtimeFailure)
  const aecP95 = valid.map(row => row.aec.p95Ms).filter(Number.isFinite)
  const aecP99 = valid.map(row => row.aec.p99Ms).filter(Number.isFinite)
  const ratios = valid.map(row => row.candidateSmartnet.inferenceP95Ms / row.baselineSmartnet.inferenceP95Ms).filter(Number.isFinite)
  const run = {
    schema: 'aec-shadow-v2-offline-run-v1', experiment: protocol.experiment, protocolSha256, complete,
    createdAtUtc: new Date().toISOString(), nodeVersion: process.version, platform: process.platform, arch: process.arch,
    model: protocol.baseline.model, modelSha256: protocol.baseline.modelSha256, candidateSha256: protocol.candidate.sha256,
    quietProtection: protocol.baseline.quietProtection, pauseSuppression: true,
    fixedAecBridgeSamples: BRIDGE, commonPrefixSamples: PREFIX, totalCompensationSamples: COMPENSATION,
    sidechainChannels: ['aec', 'rawMic', 'reference'], restorationAlpha: .9, restorationAlignmentSamples: 304,
    scenes: scenes.length, rows, failures,
    timingSummary: {
      aecWorstSceneP95Ms: aecP95.length ? Math.max(...aecP95) : null,
      aecWorstSceneP99Ms: aecP99.length ? Math.max(...aecP99) : null,
      smartnetP95RatioMedian: ratios.length ? ratios.slice().sort((a, b) => a - b)[Math.floor(ratios.length / 2)] : null,
      smartnetP95RatioMax: ratios.length ? Math.max(...ratios) : null,
    },
    boundary: 'Offline current SmartNet neural stage plus completed pause envelope and research-only AEC v2 restoration. AEC/raw/reference/evidence share the fixed 480-sample bridge; common prefix plus bridge gives 960-sample compensation; SmartNet synthesis alignment is 304 samples; one-second zero tail. No target is read by inference. No realtime Worklet/Worker scheduling, codec, network, physical microphone, native capture AEC, external call or final holdout.',
  }
  await atomicWrite(RUN_PATH, json(run))
  console.log(json({ complete, scenes: scenes.length, failures: failures.length, timingSummary: run.timingSummary }))
  if (!complete) process.exitCode = 2
}

function installAlphaAblation(alpha) {
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error('Invalid alpha ablation')
  const prototype = EchoRestorationV2.prototype
  const original = prototype.blend
  prototype.blend = function (delayedAec, output) {
    if (alpha === 0) {
      this.restoredBlocks++
      return
    }
    for (let i = 0; i < delayedAec.length; i++) {
      output[i] += alpha * this.envelope.weight * (delayedAec[i] - output[i])
    }
    this.restoredBlocks++
  }
  return () => { prototype.blend = original }
}

function installColdLockOffAblation() {
  const prototype = ColdStartPolicy.prototype
  const original = prototype.startColdLock
  prototype.startColdLock = function () {
    original.call(this)
    this.locked = false
  }
  return () => { prototype.startColdLock = original }
}

async function loadMainContext(scene, mainRow, Constants) {
  const input = readWav(await readFile(scene.input)).samples
  const reference = readWav(await readFile(scene.reference)).samples
  const { dry, ref, baselineInput } = makeStreams(input, reference, Constants)
  const mainAec = readWav(await readFile(resolve(AUDIO, mainRow.files[`${scene.id}--aec.wav`] ? `${scene.id}--aec.wav` : ''))).samples
  const evidenceDocument = await loadJson(resolve(EVIDENCE, mainRow.evidenceFile))
  if (evidenceDocument.blocks !== dry.length / Constants.HOP || evidenceDocument.evidence.length !== evidenceDocument.blocks) {
    throw new Error(`Main evidence clock mismatch: ${scene.id}`)
  }
  const aec = new Float32Array(dry.length)
  aec.set(mainAec, Constants.COMPENSATION)
  const rawMic = new Float32Array(dry.length)
  rawMic.set(input, Constants.COMPENSATION)
  const sideReference = new Float32Array(dry.length)
  sideReference.set(reference, Constants.COMPENSATION)
  return { input, reference, dry, ref, baselineInput, aec, rawMic, sideReference, evidence: evidenceDocument.evidence }
}

async function runAblations() {
  const { protocol, protocolSha256 } = await verifyProtocol()
  const run = await loadJson(RUN_PATH)
  if (!run.complete || run.protocolSha256 !== protocolSha256) throw new Error('Main v2 run must be complete before ablations')
  const {
    AecShadowAdapterV2, AEC_SHADOW_V2_BRIDGE_SAMPLES: BRIDGE, AEC_SHADOW_V2_COMMON_PREFIX_SAMPLES: PREFIX,
    AEC_SHADOW_V2_COMPENSATION_SAMPLES: COMPENSATION, AEC_SHADOW_V2_HOP: HOP,
  } = await import('./aec-shadow-adapter-v2.ts')
  const { EchoRestorationV2: _EchoRestorationV2 } = await import('./echo-restoration-v2.ts')
  const { ColdStartPolicy: _ColdStartPolicy } = await import('./aec-cold-start-policy.ts')
  const { configureShadowRuntime, createShadowSessions, renderCurrentSmartNetV2 } = await import('./aec-shadow-current-smartnet-v2.ts')
  const Constants = { BRIDGE, PREFIX, COMPENSATION, HOP }
  configureShadowRuntime(pathToFileURL(resolve(REPO, 'client/node_modules/onnxruntime-web/dist') + sep).href)
  const sessions = await createShadowSessions(await readFile(MODEL_PATH), await readFile(VAD_PATH))
  const sceneMap = new Map(protocol.corpora.flatMap(corpus => corpus.cases).map(scene => [scene.id, scene]))
  const mainById = new Map(run.rows.map(row => [row.id, row]))
  const rows = [], failures = [], parity = []
  try {
    for (const id of ABLATION_SCENE_IDS) {
      const scene = sceneMap.get(id)
      const mainRow = mainById.get(id)
      const context = await loadMainContext(scene, mainRow, Constants)
      for (const variant of ABLATION_VARIANTS) {
        try {
          if (variant.id === 'alpha-0.9') {
            const source = resolve(AUDIO, `${id}--candidate.wav`)
            const name = `${id}--${variant.id}.wav`
            await copyFile(source, resolve(ABLATION_AUDIO, name))
            rows.push({ id, variant: variant.id, runtimeFailure: null,
              files: { candidate: name }, candidateSha256: mainRow.files[`${id}--candidate.wav`],
              aec: mainRow.aec, baselineSmartnet: mainRow.baselineSmartnet, candidateSmartnet: mainRow.candidateSmartnet,
              reusedMainAlpha09: true })
            console.log(json({ id, variant: variant.id, reusedMainAlpha09: true }))
            continue
          }

          let aec = context.aec, rawMic = context.rawMic, reference = context.sideReference, evidence = context.evidence
          let aecStats = mainRow.aec
          let variantAecName = null
          if (!variant.coldLock) {
            const restore = installColdLockOffAblation()
            const adapter = new AecShadowAdapterV2()
            try {
              const processed = processAec(adapter, context.dry, context.ref, Constants)
              aec = processed.aec; rawMic = processed.rawMic; reference = processed.reference; evidence = processed.evidence
              aecStats = adapter.stats()
            } finally {
              adapter.dispose()
              restore()
            }
            variantAecName = `${id}--${variant.id}--aec.wav`
            const bytes = writeWav(aec.subarray(COMPENSATION, COMPENSATION + context.input.length), 48_000)
            await atomicWrite(resolve(ABLATION_AUDIO, variantAecName), bytes)
          }

          const renderOptions = variant.sidechain ? { aec, rawMic, reference, evidence } : undefined
          let render
          if (variant.sidechain && variant.alpha !== .9) {
            const restore = installAlphaAblation(variant.alpha)
            try { render = await renderCurrentSmartNetV2(aec, sessions.smartnet, sessions.vad, renderOptions) } finally { restore() }
          } else {
            render = await renderCurrentSmartNetV2(aec, sessions.smartnet, sessions.vad, renderOptions)
          }
          const candidate = render.samples.subarray(COMPENSATION, COMPENSATION + context.input.length)
          if (!candidate.every(Number.isFinite)) throw new Error('Non-finite ablation output')
          const name = `${id}--${variant.id}.wav`
          const bytes = writeWav(candidate, 48_000)
          await atomicWrite(resolve(ABLATION_AUDIO, name), bytes)
          const { samples: _samples, ...candidateSmartnet } = render
          const row = { id, variant: variant.id, runtimeFailure: null, files: { candidate: name },
            candidateSha256: sha(bytes), aec: aecStats, baselineSmartnet: mainRow.baselineSmartnet, candidateSmartnet }
          if (variantAecName) {
            row.files.aec = variantAecName
            row.aecSha256 = sha(await readFile(resolve(ABLATION_AUDIO, variantAecName)))
          }
          if (variant.id === 'alpha-0.9' || (variant.alpha === .9 && variant.id === 'alpha-0.9')) {
            row.mainAlpha09Parity = true
          }
          rows.push(row)
          console.log(json({ id, variant: variant.id, restoration: render.restoration }))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          failures.push({ id, variant: variant.id, error: message })
          rows.push({ id, variant: variant.id, runtimeFailure: message, files: {} })
          console.error(json({ id, variant: variant.id, runtimeFailure: message }))
        }
      }

      if (id === ABLATION_SCENE_IDS[0]) {
        const restore = installAlphaAblation(.9)
        try {
          const render = await renderCurrentSmartNetV2(context.aec, sessions.smartnet, sessions.vad, {
            aec: context.aec, rawMic: context.rawMic, reference: context.sideReference, evidence: context.evidence,
          })
          const probe = render.samples.subarray(COMPENSATION, COMPENSATION + context.input.length)
          const probeBytes = writeWav(probe, 48_000)
          const mainBytes = await readFile(resolve(AUDIO, `${id}--candidate.wav`))
          parity.push({ id, alpha: .9, bitExact: sha(probeBytes) === sha(mainBytes),
            probeSha256: sha(probeBytes), mainSha256: sha(mainBytes) })
        } finally { restore() }
      }
    }
  } finally {
    await sessions.smartnet.release()
    await sessions.vad.release()
  }

  const expected = ABLATION_SCENE_IDS.length * ABLATION_VARIANTS.length
  const complete = rows.length === expected && rows.every(row => row.runtimeFailure === null) && parity.length === 1 && parity[0].bitExact
  const ablationRun = {
    schema: 'aec-shadow-v2-offline-ablation-run-v1', experiment: protocol.experiment, protocolSha256,
    createdAtUtc: new Date().toISOString(), complete, sceneIds: ABLATION_SCENE_IDS, variants: ABLATION_VARIANTS,
    rows, failures, alpha09PatchParity: parity,
    boundary: 'Diagnostic fixed-subset ablations. Runtime patches affect only the named mechanism and are restored in finally. Alpha .9 patch parity is checked bit-for-bit against the unpatched main candidate on the first subset scene.',
  }
  await atomicWrite(resolve(OUT, 'ablation-run.json'), json(ablationRun))
  console.log(json({ complete, scenes: ABLATION_SCENE_IDS.length, variants: ABLATION_VARIANTS.length, rows: rows.length, failures: failures.length, parity }))
  if (!complete) process.exitCode = 2
}

async function runCpuBenchmark() {
  const { protocol, protocolSha256 } = await verifyProtocol()
  const { AecShadowAdapterV2, AEC_SHADOW_V2_HOP: HOP } = await import('./aec-shadow-adapter-v2.ts')
  const scene = protocol.corpora.flatMap(corpus => corpus.cases).find(item => item.id === 'p230-from-p225-direct-80ms')
  if (!scene) throw new Error('CPU benchmark development scene missing')
  const reference = readWav(await readFile(scene.reference)).samples
  const input = readWav(await readFile(scene.input)).samples
  const sourceBlocks = Math.floor(reference.length / HOP)
  const referenceBlocks = Array.from({ length: sourceBlocks }, (_, block) => reference.subarray(block * HOP, block * HOP + HOP))
  const inputBlocks = Array.from({ length: sourceBlocks }, (_, block) => input.subarray(block * HOP, block * HOP + HOP))
  const warmupBlocks = 2_000, measureBlocks = 8_000, rounds = 3
  const results = []
  for (let round = 0; round < rounds; round++) {
    const adapter = new AecShadowAdapterV2()
    const ref = new Float32Array(HOP), dry = new Float32Array(HOP), out = new Float32Array(HOP)
    const raw = new Float32Array(HOP), sideRef = new Float32Array(HOP)
    try {
      for (let block = 0; block < warmupBlocks; block++) {
        const source = block % sourceBlocks
        ref.set(referenceBlocks[source]); dry.set(inputBlocks[source])
        adapter.process(ref, dry, out, { rawMic: raw, reference: sideRef })
      }
      const timings = new Float64Array(measureBlocks)
      let checksum = 0
      for (let block = 0; block < measureBlocks; block++) {
        const source = block % sourceBlocks
        ref.set(referenceBlocks[source]); dry.set(inputBlocks[source])
        const started = performance.now()
        adapter.process(ref, dry, out, { rawMic: raw, reference: sideRef })
        timings[block] = performance.now() - started
        checksum += out[block % HOP]
      }
      const sorted = Float64Array.from(timings).sort()
      results.push({ round, p50Ms: percentile(sorted, .5), p95Ms: percentile(sorted, .95), p99Ms: percentile(sorted, .99),
        maxMs: sorted.at(-1), checksum, stats: adapter.stats() })
    } finally { adapter.dispose() }
  }
  const median = key => results.map(row => row[key]).sort((a, b) => a - b)[Math.floor(results.length / 2)]
  const p95Ms = median('p95Ms'), p99Ms = median('p99Ms')
  const report = {
    schema: 'aec-shadow-v2-current-policy-cpu-v1', createdAtUtc: new Date().toISOString(), researchOnly: true,
    protocolSha256, candidateSha256: protocol.candidate.sha256, implementation: 'AecShadowAdapterV2/current policy v2, unoptimized',
    scene: scene.id, audio: { inputSha256: scene.sourceHashes.input, referenceSha256: scene.sourceHashes.reference, sourceBlocks },
    protocol: { sampleRate: 48_000, hopSamples: HOP, warmupBlocks, measureBlocks, rounds, timer: 'performance.now' },
    currentPolicy: { p50Ms: median('p50Ms'), p95Ms, p99Ms, worstRoundP95Ms: Math.max(...results.map(row => row.p95Ms)),
      worstRoundP99Ms: Math.max(...results.map(row => row.p99Ms)), maxMs: Math.max(...results.map(row => row.maxMs)),
      candidateOnlyGate: p95Ms <= protocol.gates.aecP95MaxMs && p99Ms <= protocol.gates.aecP99MaxMs },
    optimizedV2Acceptance: { status: 'NOT-EVALUATED', reason: protocol.cpuAcceptance.optimizedReason },
    results: results.map(({ stats, ...row }) => ({ ...row, delaySamples: stats.delaySamples, updates: stats.updates,
      selectedBlocks: stats.selectedBlocks, uncertainBlocks: stats.uncertainBlocks, rejectedDelayMoves: stats.rejectedDelayMoves,
      cold: stats.cold })),
    boundary: 'Node CPU microbenchmark of the current unoptimized policy v2 adapter on one development scene. It is not browser AudioWorklet/device certification and it is not evidence for an optimized v2 drop-in.',
  }
  await atomicWrite(resolve(OUT, 'cpu-current-policy.json'), json(report))
  console.log(json({ currentPolicy: report.currentPolicy, optimizedV2Acceptance: report.optimizedV2Acceptance }))
}

async function main() {
  const mode = process.argv[2]
  if (mode === 'prepare') {
    const { protocol, protocolSha256 } = await buildProtocol()
    console.log(json({ protocolSha256, scenes: protocol.coverage.declaredScenes,
      corpora: protocol.corpora.map(corpus => ({ name: corpus.name, cases: corpus.cases.length })),
      ablationScenes: ABLATION_SCENE_IDS.length, ablationVariants: ABLATION_VARIANTS.length,
      optimizedV2Acceptance: protocol.cpuAcceptance.optimizedV2 }))
    return
  }
  if (mode === 'run') return runExperiment()
  if (mode === 'ablate') return runAblations()
  if (mode === 'benchmark') return runCpuBenchmark()
  throw new Error('Usage: node aec-shadow-v2-runner.mjs prepare|benchmark|run|ablate')
}

let EchoRestorationV2, ColdStartPolicy
try {
  ;({ EchoRestorationV2 } = await import('./echo-restoration-v2.ts'))
  ;({ ColdStartPolicy } = await import('./aec-cold-start-policy.ts'))
} catch (error) {
  console.error(error)
  process.exitCode = 1
}

if (!process.exitCode) main().catch(error => { console.error(error); process.exitCode = 1 })
