// Research-only, offline veto for SmartNet auxiliary speech evidence.
//
// This does not suppress audio and is intentionally not imported by the client.
// It rewrites only the speech probability consumed by the offline pause-gate A/B.
// A click can otherwise turn a short 3-6 hop speech-head burst into a 320 ms
// protected-speech window. Boundary confirmation is deliberately non-causal:
// the evaluator must see the next negative hop (or EOF) before it can know that
// a run is short rather than the beginning of clean speech.
export const SMARTNET_AUX_HOP = 480
export const SMARTNET_AUX_RATE = 48_000
export const SMARTNET_AUX_FRAME_MS = SMARTNET_AUX_HOP / SMARTNET_AUX_RATE * 1_000

// Predeclared before the corpus run. Do not tune these on the evaluation set.
export const TRANSIENT_VETO_PROFILE = Object.freeze({
  speechThreshold: .1,
  transientThreshold: .8,
  minFrames: 3,
  maxFrames: 6,
  confirmation: 'run-end',
})

// Conservative acceptance: speech preservation dominates click efficacy.
// Rates are pooled frame rates; click recall is pooled over labelled 3-6 hop
// speech-head bursts that overlap a known click window.
export const CONSERVATIVE_VETO_GATE = Object.freeze({
  speechWindowToleranceDb: .1,
  maxSpeechWindowRegressionRate: 0,
  minWorstSpeechWindowDeltaDb: -.1,
  maxNoClickFalseVetoRate: .01,
  maxCleanFalseVetoRate: .01,
  minClickBurstVetoRecall: .5,
  minMedianClickResidualImprovementDb: .5,
  minMedianPauseOutputImprovementDb: 1,
  maxAdditionalLatencyMs: 0,
})

function probability(value, name) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be finite and in [0, 1]`)
}

export function transientVetoProfile(overrides = {}) {
  const profile = { ...TRANSIENT_VETO_PROFILE, ...overrides }
  probability(profile.speechThreshold, 'speechThreshold')
  probability(profile.transientThreshold, 'transientThreshold')
  if (!Number.isInteger(profile.minFrames) || !Number.isInteger(profile.maxFrames)
    || profile.minFrames < 1 || profile.maxFrames < profile.minFrames) {
    throw new Error('minFrames/maxFrames must be ordered positive integers')
  }
  if (profile.confirmation !== 'run-end') throw new Error('Only offline run-end confirmation is supported')
  return Object.freeze(profile)
}

/**
 * Offline boundary-confirmed simulation. Frames may be [speech, transient,
 * interferer] tuples or objects with speech/transient properties. Interferer is
 * not used. A complete speech>=0.1 run is vetoed only when its length is 3-6 and
 * every frame has transient>=0.8. Long speech runs are left byte-for-byte
 * unchanged, avoiding the onset regression of a causal streaming guess.
 *
 * Confirming a six-hop run requires six hops of buffering (60 ms at 48 kHz),
 * which exceeds the existing 49 ms gate reserve. This is reported as latency
 * and fails the zero-added-latency conservative gate; it is not production-safe.
 */
export function vetoTransientSpeechBursts(frames, overrides = {}) {
  if (!Array.isArray(frames)) throw new Error('frames must be an array')
  const profile = transientVetoProfile(overrides)
  const normalized = frames.map((frame, index) => {
    const value = Array.isArray(frame) ? frame : [frame?.speech, frame?.transient]
    probability(value[0], `frames[${index}].speech`)
    probability(value[1], `frames[${index}].transient`)
    return value
  })
  const probabilities = normalized.map(frame => frame[0])
  const vetoMask = new Array(frames.length).fill(false)
  const reasons = new Array(frames.length).fill(null)
  const burstIds = new Array(frames.length).fill(null)
  const bursts = []
  let burstId = -1
  let start = 0

  const closeRun = end => {
    if (start >= end) return
    const length = end - start
    if (length < profile.minFrames || length > profile.maxFrames) return
    const highTransient = normalized.slice(start, end).every(frame => frame[1] >= profile.transientThreshold)
    const burst = {
      id: burstId,
      start,
      end,
      frames: length,
      vetoed: highTransient,
      confirmationAt: end,
      confirmationDelayFrames: length,
      confirmationDelayMs: length * SMARTNET_AUX_FRAME_MS,
    }
    bursts.push(burst)
    if (!highTransient) return
    for (let index = start; index < end; index++) {
      probabilities[index] = 0
      vetoMask[index] = true
      reasons[index] = 'confirmed-short-transient-speech-burst'
      burstIds[index] = burstId
    }
  }

  while (start < normalized.length) {
    if (normalized[start][0] < profile.speechThreshold) { start++; continue }
    burstId++
    let end = start + 1
    while (end < normalized.length && normalized[end][0] >= profile.speechThreshold) end++
    for (let index = start; index < end; index++) burstIds[index] = burstId
    closeRun(end)
    start = end
  }

  const vetoedFrames = vetoMask.reduce((sum, value) => sum + (value ? 1 : 0), 0)
  const maxRetroactiveFrames = bursts.reduce((maximum, burst) => burst.vetoed ? Math.max(maximum, burst.frames) : maximum, 0)
  const maxLatencyMs = maxRetroactiveFrames * SMARTNET_AUX_FRAME_MS
  return {
    profile,
    probabilities,
    vetoMask,
    reasons,
    burstIds,
    bursts,
    stats: {
      frames: frames.length,
      vetoedFrames,
      vetoedMs: +(vetoedFrames * SMARTNET_AUX_FRAME_MS).toFixed(2),
      shortBursts: bursts.length,
      vetoedShortBursts: bursts.filter(burst => burst.vetoed).length,
    },
    causality: {
      causal: false,
      offlineConfirmation: true,
      lookaheadFrames: maxRetroactiveFrames,
      lookaheadMs: maxLatencyMs,
      maxAdditionalLatencySamples: maxRetroactiveFrames * SMARTNET_AUX_HOP,
      additionalLatencySamples: maxRetroactiveFrames * SMARTNET_AUX_HOP,
      additionalLatencyMs: maxLatencyMs,
      retroactivelyRewrittenFrames: maxRetroactiveFrames,
      classifierHopMs: SMARTNET_AUX_FRAME_MS,
      existingGateReserveMs: 49,
      exceedsExistingGateReserveMs: +(Math.max(0, maxLatencyMs - 49)).toFixed(2),
      decisionSampleThroughFormula: 'run end (next negative hop or EOF)',
      prefixInvariant: false,
      note: 'Boundary confirmation preserves long clean speech but needs offline buffering; not safe for the current realtime reserve.',
    },
  }
}

/** Non-causal annotation only: mark every frame belonging to a short run. */
export function labelShortSpeechBursts(frames, overrides = {}) {
  const profile = transientVetoProfile(overrides)
  const speech = frames.map(frame => Array.isArray(frame) ? frame[0] : frame.speech)
  for (const value of speech) probability(value, 'speech probability')
  const labels = new Array(frames.length).fill(false)
  let start = 0
  while (start < speech.length) {
    if (speech[start] < profile.speechThreshold) { start++; continue }
    let end = start + 1
    while (end < speech.length && speech[end] >= profile.speechThreshold) end++
    if (end - start >= profile.minFrames && end - start <= profile.maxFrames) {
      for (let index = start; index < end; index++) labels[index] = true
    }
    start = end
  }
  return labels
}
