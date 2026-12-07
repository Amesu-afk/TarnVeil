// Research-only causal, hint-conditioned SmartNet speech-head veto (v2).
// No production module imports this file. No audio samples are modified here;
// only the speech probability fed to the offline pause gate is changed.
import { CONSERVATIVE_VETO_GATE, SMARTNET_AUX_HOP, SMARTNET_AUX_FRAME_MS } from './transient-veto.mjs'

// Predeclared before v2 scoring. Development-only; not an accepted profile.
export const TRANSIENT_VETO_V2_PROFILE = Object.freeze({
  speechThreshold: .1,
  transientThreshold: .8,
  decisionFrame: 3,
  hintLeadSamples: 0,
  hintTailSamples: 2400,
  vetoedFramesPerRun: 1,
})

function probability(value, name) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be finite and in [0, 1]`)
}

export function transientVetoV2Profile(overrides = {}) {
  const profile = { ...TRANSIENT_VETO_V2_PROFILE, ...overrides }
  probability(profile.speechThreshold, 'speechThreshold')
  probability(profile.transientThreshold, 'transientThreshold')
  if (profile.decisionFrame !== 3 || profile.vetoedFramesPerRun !== 1) throw new Error('v2 must decide once on frame three')
  if (!Number.isInteger(profile.hintLeadSamples) || !Number.isInteger(profile.hintTailSamples)
    || profile.hintLeadSamples !== 0 || profile.hintTailSamples < 0) {
    throw new Error('v2 hints must be causal: zero lead and a non-negative tail')
  }
  return Object.freeze(profile)
}

/**
 * Causal streaming simulation. At the third consecutive speech>=0.1 frame,
 * veto that frame only if all three frames have transient>=0.8 and a trusted
 * hint has already started and overlaps the run interval. The first two frames
 * are never rewritten. A single zero on frame three prevents the existing
 * four-consecutive-frame opener from firing for a 3-6 frame click burst.
 *
 * Hint windows are [at, at + 2400). A future hint is never used. The decision
 * uses samples through the current 480-sample hop, so added latency is zero.
 */
export function vetoTransientSpeechBurstsV2(frames, hints = [], overrides = {}) {
  if (!Array.isArray(frames)) throw new Error('frames must be an array')
  if (!Array.isArray(hints)) throw new Error('hints must be an array')
  const profile = transientVetoV2Profile(overrides)
  const normalizedHints = hints.map((hint, index) => {
    const at = Array.isArray(hint) ? hint[0] : hint?.at
    if (!Number.isFinite(at) || at < 0) throw new Error(`hints[${index}].at must be a non-negative finite sample`)
    return { at, end: at + profile.hintTailSamples, kind: hint?.kind ?? null }
  })
  const normalized = frames.map((frame, index) => {
    const value = Array.isArray(frame) ? frame : [frame?.speech, frame?.transient]
    probability(value[0], `frames[${index}].speech`)
    probability(value[1], `frames[${index}].transient`)
    return value
  })

  const probabilities = normalized.map(frame => frame[0])
  const vetoMask = new Array(frames.length).fill(false)
  const reasons = new Array(frames.length).fill(null)
  const decisions = []
  let speechRun = 0
  let transientRun = 0
  let runStart = 0
  let speechRuns = 0
  let eligibleRuns = 0
  let vetoedRuns = 0

  for (let index = 0; index < normalized.length; index++) {
    const speech = normalized[index][0]
    const transient = normalized[index][1]
    if (speech < profile.speechThreshold) {
      speechRun = 0
      transientRun = 0
      continue
    }
    if (speechRun === 0) {
      runStart = index
      speechRuns++
    }
    speechRun++
    transientRun = transient >= profile.transientThreshold ? transientRun + 1 : 0
    if (speechRun !== profile.decisionFrame || transientRun < profile.decisionFrame) continue

    eligibleRuns++
    const runStartSample = runStart * SMARTNET_AUX_HOP
    const currentEndSample = (index + 1) * SMARTNET_AUX_HOP
    // Both conditions are causal: the hint has started by the current hop end,
    // and its tail reaches into the already observed run interval.
    const overlapping = normalizedHints.filter(hint => hint.at < currentEndSample && hint.end > runStartSample)
    if (!overlapping.length) continue
    vetoedRuns++
    probabilities[index] = 0
    vetoMask[index] = true
    reasons[index] = 'causal-hinted-short-transient-speech-run'
    decisions.push({
      frame: index,
      runStartFrame: runStart,
      runStartSample,
      decisionThroughSample: currentEndSample,
      hintAts: overlapping.map(hint => hint.at),
      hintKinds: overlapping.map(hint => hint.kind),
    })
  }

  const vetoedFrames = vetoMask.reduce((sum, value) => sum + (value ? 1 : 0), 0)
  return {
    profile,
    probabilities,
    vetoMask,
    reasons,
    decisions,
    stats: {
      frames: frames.length,
      speechRuns,
      eligibleRuns,
      vetoedRuns,
      missedEligibleRuns: eligibleRuns - vetoedRuns,
      vetoedFrames,
      vetoedMs: vetoedFrames * SMARTNET_AUX_FRAME_MS,
    },
    causality: {
      causal: true,
      hintConditioned: true,
      lookaheadFrames: 0,
      lookaheadMs: 0,
      maxAdditionalLatencySamples: 0,
      additionalLatencySamples: 0,
      additionalLatencyMs: 0,
      retroactivelyRewrittenFrames: 0,
      classifierHopMs: SMARTNET_AUX_FRAME_MS,
      existingGateReserveMs: 49,
      exceedsExistingGateReserveMs: 0,
      decisionSampleThroughFormula: '(sequence + 1) * 480',
      prefixInvariant: true,
      hintWindow: { leadSamples: profile.hintLeadSamples, tailSamples: profile.hintTailSamples },
      note: 'Only the third frame is rewritten at its own hop; future hints and past audio are never used.',
    },
  }
}

export const V2_CONSERVATIVE_GATE = CONSERVATIVE_VETO_GATE
