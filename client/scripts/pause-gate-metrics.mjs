// Shared offline metrics for the pause-gate A/B and corpus evaluator.
// Labels are evaluation-only; no label or clean reference enters a veto decision.
import { CONSERVATIVE_VETO_GATE, SMARTNET_AUX_HOP } from './transient-veto.mjs'

const energyFloor = 1e-20
export const db = value => 20 * Math.log10(Math.max(value, 1e-12))
export const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const sum = values => values.reduce((total, value) => total + value, 0)
const rate = (numerator, denominator) => denominator ? numerator / denominator : 0

export function regionMetrics(reference, estimate, mask, hop = SMARTNET_AUX_HOP) {
  let count = 0, outputEnergy = 0, residualEnergy = 0, residualPeak = 0
  const length = Math.min(reference.length, estimate.length)
  for (let sample = 0; sample < length; sample++) {
    if (!mask[Math.floor(sample / hop)]) continue
    const value = estimate[sample]
    const residual = value - reference[sample]
    count++
    outputEnergy += value * value
    residualEnergy += residual * residual
    residualPeak = Math.max(residualPeak, Math.abs(residual))
  }
  return {
    samples: count,
    outputRmsDb: count ? +db(Math.sqrt(outputEnergy / count)).toFixed(2) : null,
    residualRmsDb: count ? +db(Math.sqrt(residualEnergy / count)).toFixed(2) : null,
    residualPeakDbfs: count ? +db(residualPeak).toFixed(2) : null,
  }
}

export function speechWindowMetrics(reference, baseline, candidate, speechMask,
  hop = SMARTNET_AUX_HOP, toleranceDb = CONSERVATIVE_VETO_GATE.speechWindowToleranceDb) {
  const frames = Math.min(speechMask.length, Math.floor(reference.length / hop),
    Math.floor(baseline.length / hop), Math.floor(candidate.length / hop))
  let windows = 0, changedWindows = 0, regressions = 0, changedSamples = 0
  let worstDeltaDb = 0
  for (let frame = 0; frame < frames; frame++) {
    if (!speechMask[frame]) continue
    let baselineEnergy = 0, candidateEnergy = 0, changed = false
    for (let offset = 0; offset < hop; offset++) {
      const sample = frame * hop + offset
      const before = baseline[sample]
      const after = candidate[sample]
      baselineEnergy += before * before
      candidateEnergy += after * after
      if (Math.abs(after - before) > 1e-9) { changed = true; changedSamples++ }
    }
    windows++
    if (changed) changedWindows++
    const deltaDb = baselineEnergy <= energyFloor && candidateEnergy <= energyFloor ? 0
      : baselineEnergy <= energyFloor ? 120
        : 10 * Math.log10(Math.max(candidateEnergy, energyFloor) / baselineEnergy)
    if (deltaDb < worstDeltaDb) worstDeltaDb = deltaDb
    if (deltaDb < -toleranceDb) regressions++
  }
  return {
    windows,
    changedWindows,
    changedSamples,
    regressions,
    regressionRate: rate(regressions, windows),
    worstDeltaDb: windows ? +worstDeltaDb.toFixed(2) : null,
    toleranceDb,
    definition: 'candidate minus QA-24 energy per labelled 480-sample clean-speech window; regression below -tolerance',
  }
}

export function vetoDecisionMetrics(veto, labels, { noClick = false, cleanControl = false } = {}) {
  const length = veto.vetoMask.length
  for (const key of ['speech', 'click', 'pause', 'cleanTransientProxy', 'speechHeadBurst3to6']) {
    if (!Array.isArray(labels?.[key]) || labels[key].length !== length) throw new Error(`Missing aligned label: ${key}`)
  }
  const hasHintLabels = Array.isArray(labels.hint)
  if (hasHintLabels && labels.hint.length !== length) throw new Error('Missing aligned label: hint')
  let vetoedFrames = 0, falseVetoFrames = 0, clickVetoFrames = 0, plosiveProxyFalseVetoFrames = 0
  let hintVetoFrames = 0, hintOnlyVetoFrames = 0
  for (let frame = 0; frame < length; frame++) {
    if (!veto.vetoMask[frame]) continue
    vetoedFrames++
    if (labels.speech[frame]) falseVetoFrames++
    if (labels.click[frame]) clickVetoFrames++
    if (labels.speech[frame] && labels.cleanTransientProxy[frame]) plosiveProxyFalseVetoFrames++
    if (hasHintLabels && labels.hint[frame]) {
      hintVetoFrames++
      if (!labels.click[frame]) hintOnlyVetoFrames++
    }
  }

  let vetoBursts = 0, falseVetoBursts = 0
  for (let frame = 0; frame < length;) {
    if (!veto.vetoMask[frame]) { frame++; continue }
    let end = frame + 1
    while (end < length && veto.vetoMask[end]) end++
    vetoBursts++
    for (let at = frame; at < end; at++) if (labels.speech[at]) { falseVetoBursts++; break }
    frame = end
  }

  let candidateClickBursts = 0, vetoedClickBursts = 0
  for (let frame = 0; frame < length;) {
    if (!labels.speechHeadBurst3to6[frame]) { frame++; continue }
    let end = frame + 1
    while (end < length && labels.speechHeadBurst3to6[end]) end++
    let click = false, vetoed = false
    for (let at = frame; at < end; at++) {
      click ||= labels.click[at]
      vetoed ||= veto.vetoMask[at]
    }
    if (click) {
      candidateClickBursts++
      if (vetoed) vetoedClickBursts++
    }
    frame = end
  }

  const falseVetoRate = rate(falseVetoFrames, vetoedFrames)
  return {
    vetoedFrames,
    vetoBursts,
    falseVetoFrames,
    falseVetoRate: +falseVetoRate.toFixed(6),
    falseVetoBursts,
    clickVetoFrames,
    hintVetoFrames: hasHintLabels ? hintVetoFrames : null,
    hintOnlyVetoFrames: hasHintLabels ? hintOnlyVetoFrames : null,
    plosiveProxyFalseVetoFrames,
    candidateClickBursts,
    vetoedClickBursts,
    clickBurstVetoRecall: candidateClickBursts ? +(vetoedClickBursts / candidateClickBursts).toFixed(6) : null,
    noClickFalseVetoRate: noClick ? +falseVetoRate.toFixed(6) : null,
    cleanFalseVetoRate: cleanControl ? +falseVetoRate.toFixed(6) : null,
    plosiveDefinition: 'cleanTransientProxy is a signal-based proxy, not a manually annotated plosive label',
  }
}

export function clickEventMetrics(clean, qa, veto, hints, durationSamples = 2_400) {
  const events = []
  for (const hint of hints ?? []) {
    const start = Math.max(0, Math.floor(hint.at))
    const end = Math.min(clean.length, qa.length, veto.length, start + durationSamples)
    if (end <= start) continue
    const mask = new Array(Math.ceil(clean.length / SMARTNET_AUX_HOP)).fill(false)
    for (let sample = start; sample < end; sample++) mask[Math.floor(sample / SMARTNET_AUX_HOP)] = true
    const before = regionMetrics(clean, qa, mask)
    const after = regionMetrics(clean, veto, mask)
    events.push({
      at: start,
      end,
      qaResidualRmsDb: before.residualRmsDb,
      vetoResidualRmsDb: after.residualRmsDb,
      qaResidualPeakDbfs: before.residualPeakDbfs,
      vetoResidualPeakDbfs: after.residualPeakDbfs,
      improvementDb: before.residualRmsDb == null || after.residualRmsDb == null ? null
        : +(before.residualRmsDb - after.residualRmsDb).toFixed(2),
    })
  }
  const improvements = events.map(event => event.improvementDb).filter(Number.isFinite)
  return {
    durationSamples,
    events,
    count: events.length,
    medianResidualImprovementDb: median(improvements),
    medianQaResidualRmsDb: median(events.map(event => event.qaResidualRmsDb)),
    medianVetoResidualRmsDb: median(events.map(event => event.vetoResidualRmsDb)),
    definition: 'per-event median of QA residual RMS dB minus veto residual RMS dB over [hint.at, hint.at + 2400); positive is quieter',
  }
}

export function comparePauseGateArms({ clean, qa, vetoOutput, veto, labels, hints,
  noClick = false, cleanControl = false }) {
  const speechWindows = speechWindowMetrics(clean, qa, vetoOutput, labels.speech)
  const decisions = vetoDecisionMetrics(veto, labels, { noClick, cleanControl })
  const click = clickEventMetrics(clean, qa, vetoOutput, hints)
  const qaPause = regionMetrics(clean, qa, labels.pause)
  const vetoPause = regionMetrics(clean, vetoOutput, labels.pause)
  return {
    speechWindows,
    decisions,
    click,
    pause: {
      qa: qaPause,
      veto: vetoPause,
      medianOutputImprovementDb: qaPause.outputRmsDb == null || vetoPause.outputRmsDb == null ? null
        : +(qaPause.outputRmsDb - vetoPause.outputRmsDb).toFixed(2),
      medianResidualImprovementDb: qaPause.residualRmsDb == null || vetoPause.residualRmsDb == null ? null
        : +(qaPause.residualRmsDb - vetoPause.residualRmsDb).toFixed(2),
      definition: 'positive improvement means veto is quieter than QA-24 in labelled pause samples',
    },
  }
}

export function evaluateConservativeGate(comparison, causality, vetoAvailable = true) {
  const checks = []
  const add = (name, actual, operator, limit, pass) => checks.push({ name, actual, operator, limit, pass })
  const speechRegressions = comparison?.speechWindows?.regressionRate
  const worstSpeech = comparison?.speechWindows?.worstDeltaDb
  const noClickFalse = comparison?.decisions?.noClickFalseVetoRate
  const cleanFalse = comparison?.decisions?.cleanFalseVetoRate
  const recall = comparison?.decisions?.clickBurstVetoRecall
  const clickImprovement = comparison?.click?.medianResidualImprovementDb
  const pauseImprovement = comparison?.pause?.medianOutputImprovementDb
  const latency = causality?.additionalLatencyMs

  add('vetoAvailable', vetoAvailable, '===', true, vetoAvailable === true)
  add('causal', causality?.causal, '===', true, causality?.causal === true)
  add('additionalLatencyMs', latency, '<=', CONSERVATIVE_VETO_GATE.maxAdditionalLatencyMs,
    Number.isFinite(latency) && latency <= CONSERVATIVE_VETO_GATE.maxAdditionalLatencyMs)
  add('speechWindowRegressionRate', speechRegressions, '<=', CONSERVATIVE_VETO_GATE.maxSpeechWindowRegressionRate,
    Number.isFinite(speechRegressions) && speechRegressions <= CONSERVATIVE_VETO_GATE.maxSpeechWindowRegressionRate)
  add('worstSpeechWindowDeltaDb', worstSpeech, '>=', CONSERVATIVE_VETO_GATE.minWorstSpeechWindowDeltaDb,
    Number.isFinite(worstSpeech) && worstSpeech >= CONSERVATIVE_VETO_GATE.minWorstSpeechWindowDeltaDb)
  add('noClickFalseVetoRate', noClickFalse, '<=', CONSERVATIVE_VETO_GATE.maxNoClickFalseVetoRate,
    Number.isFinite(noClickFalse) && noClickFalse <= CONSERVATIVE_VETO_GATE.maxNoClickFalseVetoRate)
  add('cleanFalseVetoRate', cleanFalse, '<=', CONSERVATIVE_VETO_GATE.maxCleanFalseVetoRate,
    Number.isFinite(cleanFalse) && cleanFalse <= CONSERVATIVE_VETO_GATE.maxCleanFalseVetoRate)
  add('clickBurstVetoRecall', recall, '>=', CONSERVATIVE_VETO_GATE.minClickBurstVetoRecall,
    Number.isFinite(recall) && recall >= CONSERVATIVE_VETO_GATE.minClickBurstVetoRecall)
  add('medianClickResidualImprovementDb', clickImprovement, '>=', CONSERVATIVE_VETO_GATE.minMedianClickResidualImprovementDb,
    Number.isFinite(clickImprovement) && clickImprovement >= CONSERVATIVE_VETO_GATE.minMedianClickResidualImprovementDb)
  add('medianPauseOutputImprovementDb', pauseImprovement, '>=', CONSERVATIVE_VETO_GATE.minMedianPauseOutputImprovementDb,
    Number.isFinite(pauseImprovement) && pauseImprovement >= CONSERVATIVE_VETO_GATE.minMedianPauseOutputImprovementDb)
  return {
    passed: checks.every(check => check.pass),
    failed: checks.filter(check => !check.pass).map(check => check.name),
    checks,
    thresholds: CONSERVATIVE_VETO_GATE,
  }
}

export function pooledRate(numerator, denominator) {
  return +rate(numerator, denominator).toFixed(6)
}

export function aggregateComparisons(rows) {
  const speechWindows = rows.reduce((total, row) => ({
    windows: total.windows + row.speechWindows.windows,
    changedWindows: total.changedWindows + row.speechWindows.changedWindows,
    changedSamples: total.changedSamples + row.speechWindows.changedSamples,
    regressions: total.regressions + row.speechWindows.regressions,
  }), { windows: 0, changedWindows: 0, changedSamples: 0, regressions: 0 })
  speechWindows.regressionRate = pooledRate(speechWindows.regressions, speechWindows.windows)
  const speechDeltas = rows.map(row => row.speechWindows.worstDeltaDb).filter(Number.isFinite)
  speechWindows.worstDeltaDb = speechDeltas.length ? Math.min(...speechDeltas) : null

  const decisions = rows.reduce((total, row) => ({
    vetoedFrames: total.vetoedFrames + row.decisions.vetoedFrames,
    vetoBursts: total.vetoBursts + row.decisions.vetoBursts,
    falseVetoFrames: total.falseVetoFrames + row.decisions.falseVetoFrames,
    falseVetoBursts: total.falseVetoBursts + row.decisions.falseVetoBursts,
    clickVetoFrames: total.clickVetoFrames + row.decisions.clickVetoFrames,
    hintVetoFrames: total.hintVetoFrames + (row.decisions.hintVetoFrames ?? 0),
    hintOnlyVetoFrames: total.hintOnlyVetoFrames + (row.decisions.hintOnlyVetoFrames ?? 0),
    plosiveProxyFalseVetoFrames: total.plosiveProxyFalseVetoFrames + row.decisions.plosiveProxyFalseVetoFrames,
    candidateClickBursts: total.candidateClickBursts + row.decisions.candidateClickBursts,
    vetoedClickBursts: total.vetoedClickBursts + row.decisions.vetoedClickBursts,
  }), { vetoedFrames: 0, vetoBursts: 0, falseVetoFrames: 0, falseVetoBursts: 0,
    clickVetoFrames: 0, hintVetoFrames: 0, hintOnlyVetoFrames: 0,
    plosiveProxyFalseVetoFrames: 0, candidateClickBursts: 0, vetoedClickBursts: 0 })
  decisions.falseVetoRate = pooledRate(decisions.falseVetoFrames, decisions.vetoedFrames)
  decisions.clickBurstVetoRecall = decisions.candidateClickBursts
    ? +(decisions.vetoedClickBursts / decisions.candidateClickBursts).toFixed(6) : null

  const noClickRows = rows.filter(row => row.decisions.noClickFalseVetoRate != null)
  const cleanRows = rows.filter(row => row.decisions.cleanFalseVetoRate != null)
  const noClickVetoed = sum(noClickRows.map(row => row.decisions.vetoedFrames))
  const noClickFalse = sum(noClickRows.map(row => row.decisions.falseVetoFrames))
  const cleanVetoed = sum(cleanRows.map(row => row.decisions.vetoedFrames))
  const cleanFalse = sum(cleanRows.map(row => row.decisions.falseVetoFrames))
  decisions.noClickFalseVetoRate = pooledRate(noClickFalse, noClickVetoed)
  decisions.cleanFalseVetoRate = pooledRate(cleanFalse, cleanVetoed)
  decisions.noClickScenes = noClickRows.length
  decisions.cleanControlScenes = cleanRows.length

  const clickEvents = rows.flatMap(row => row.click.events)
  const clickImprovements = clickEvents.map(event => event.improvementDb).filter(Number.isFinite)
  const pauseImprovements = rows.map(row => row.pause.medianOutputImprovementDb).filter(Number.isFinite)
  return {
    scenes: rows.length,
    speechWindows,
    decisions,
    click: {
      count: clickEvents.length,
      medianResidualImprovementDb: median(clickImprovements),
      p10ResidualImprovementDb: (() => {
        const sorted = [...clickImprovements].sort((a, b) => a - b)
        return sorted.length ? sorted[Math.floor((sorted.length - 1) * .1)] : null
      })(),
      events: clickEvents,
    },
    pause: {
      medianOutputImprovementDb: median(pauseImprovements),
      medianResidualImprovementDb: median(rows.map(row => row.pause.medianResidualImprovementDb).filter(Number.isFinite)),
      definition: 'median across scenes of QA output RMS dB minus veto output RMS dB in labelled pauses',
    },
  }
}
