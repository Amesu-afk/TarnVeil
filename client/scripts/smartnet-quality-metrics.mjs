// Shared fixed-delay metrics for isolated SmartNet quality experiments.
export function measureQuality(input, output, target, level, lag = 304) {
  const from = 48000, to = Math.min(target.length - 480, output.length - lag, 528000)
  if (to - from < 960) throw new Error('Quality cases must exceed 1.1 seconds')
  let xy = 0, xx = 0, error = 0, projected = 0, pauseIn = 0, pauseOut = 0
  const transients = [], overlap = []
  for (let i = from; i < to; i++) { xy += target[i] * output[i + lag]; xx += target[i] ** 2 }
  if (xx <= 1e-24) throw new Error('Quality reference must contain speech')
  const scale = xy / xx
  for (let at = from; at + 960 < to; at += 960) {
    let voice = 0, before = 0, after = 0
    for (let i = at; i < at + 960; i++) {
      const y = output[i + lag], s = target[i]
      voice += s * s; before += (input[i] - s) ** 2; after += (y - s) ** 2
      error += (y - scale * s) ** 2; projected += (scale * s) ** 2
    }
    const voiceRms = Math.sqrt(voice / 960)
    if (voiceRms < .004 * level && Math.sqrt(before / 960) > .001 * level) { pauseIn += before; pauseOut += after }
    if (Math.sqrt(before / 960) > .004 * level) {
      const improvement = 10 * Math.log10(before / Math.max(after, 1e-30))
      transients.push(improvement)
      if (voiceRms > .006 * level) overlap.push(improvement)
    }
  }
  const percentile = (values, fraction) => {
    values.sort((a, b) => a - b)
    return values[Math.floor((values.length - 1) * fraction)] ?? null
  }
  return { siSDR: 10 * Math.log10(projected / Math.max(error, 1e-30)), gainDB: 20 * Math.log10(Math.abs(scale)), pauseDB: pauseIn ? 10 * Math.log10(pauseIn / Math.max(pauseOut, 1e-30)) : null, transientMedianDB: percentile(transients, .5), transientP10DB: percentile(transients, .1), overlapMedianDB: percentile(overlap, .5), overlapP10DB: percentile(overlap, .1) }
}

export function compareQuality(baseline, candidate) {
  const key = row => `${row.scene}:${row.attenuation}`
  const previous = new Map(baseline.map(row => [key(row), row]))
  if (previous.size !== baseline.length || candidate.length !== baseline.length || new Set(candidate.map(key)).size !== candidate.length) throw new Error('Comparison requires identical unique cases')
  const metrics = ['siSDR', 'pauseDB', 'overlapMedianDB', 'overlapP10DB']
  const comparisons = candidate.map(row => {
    const before = previous.get(key(row))
    if (!before) throw new Error(`Missing baseline: ${key(row)}`)
    const deltas = Object.fromEntries(metrics.map(name => [name, before[name] == null ? null : row[name] - before[name]]))
    const regressions = metrics.filter(name => deltas[name] != null && (!Number.isFinite(deltas[name]) || deltas[name] < -.1))
    const levelPreserved = Math.abs(row.gainDB) <= Math.abs(before.gainDB) + .2
    const safe = row.finite !== false && Number.isFinite(row.peak) && row.peak < 1
    return { scene: row.scene, attenuation: row.attenuation, kind: row.kind, split: row.split ?? row.set, before, after: row, deltas,
      regressions, levelPreserved, safe, strictWin: safe && levelPreserved && metrics.every(name => deltas[name] == null || deltas[name] > .05),
      noRegression: safe && levelPreserved && regressions.length === 0 }
  })
  return { cases: comparisons.length, toleranceDB: .1, strictWinMarginDB: .05,
    strictWins: comparisons.filter(x => x.strictWin).length, noRegressionCases: comparisons.filter(x => x.noRegression).length,
    siSDRWins: comparisons.filter(x => x.deltas.siSDR > .05).length,
    regressions: comparisons.filter(x => !x.noRegression).map(x => ({ scene: x.scene, attenuation: x.attenuation, metrics: x.regressions, levelPreserved: x.levelPreserved, safe: x.safe, deltas: x.deltas })),
    allCasesWin: comparisons.every(x => x.strictWin), comparisons }
}
