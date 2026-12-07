import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'

// Post-inference audit only. It does not alter frozen inputs, gates or captures.
const scripts = resolve(fileURLToPath(new URL('.', import.meta.url)))
const repo = resolve(scripts, '../../../..')
const output = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const scoreBytes = await readFile(resolve(output, 'score.json'))
const score = JSON.parse(scoreBytes)
const clockGate = score.gates.find(gate => gate.name === 'clock/ten-minute-audio-context-sample-clock')
const referenceGate = score.gates.find(gate => gate.name === 'clock/decoded-reference-lag-tracked-and-corrected')
const clock = {
  analysis: 'Post-inference AudioContext frame/getOutputTimestamp audit; no wall-clock sample accumulation.',
  scoreSha256: digest(scoreBytes),
  gate: clockGate,
  metrics: score.metrics.soakClock,
}
const reference = {
  analysis: 'Post-inference sent/decoded/corrected reference cross-correlation on the shared AudioContext frame grid.',
  scoreSha256: digest(scoreBytes),
  gate: referenceGate,
  targetLagSamples: referenceGate?.details?.targetLagSamples,
  rawEndpointDriftSamples: score.metrics.rawReferenceEndpointDriftSamples,
  correctedEndpointDriftSamples: score.metrics.correctedReferenceEndpointDriftSamples,
  correctedRangeSamples: score.metrics.correctedReferenceRangeSamples,
  correctionEvents: referenceGate?.details?.correctionEvents,
  liveRows: referenceGate?.details?.liveRows,
  snapshots: score.metrics.referenceRows,
}
await atomicWrite(resolve(output, 'clock-audit.json'), JSON.stringify(clock, null, 2) + '\n')
await atomicWrite(resolve(output, 'reference-lag-audit.json'), JSON.stringify(reference, null, 2) + '\n')
await atomicWrite(resolve(output, 'clock-audit.md'), [
  '# Clock audit — AEC browser shadow v2', '',
  `Gate: **${clockGate?.status ?? 'missing'}**.`, '',
  `- Capture frame drift: ${clock.metrics?.captureFrameDriftSamples ?? 'n/a'} samples.`,
  `- Source lead: ${clock.metrics?.sourceLeadSamples ?? 'n/a'} samples; AEC-grid mapping error: ${clock.metrics?.sourceMappingErrorSamples ?? 'n/a'} samples.`,
  `- getOutputTimestamp anchors: ${clock.metrics?.outputTimestampAnchors ?? 'n/a'}.`,
  `- Raw output-timestamp/performance diagnostic: ${clock.metrics?.rawOutputClockDriftSamples ?? 'n/a'} samples (${clock.metrics?.rawOutputClockDriftPpm ?? 'n/a'} ppm); not used for capture sample accumulation.`,
].join('\n') + '\n')
await atomicWrite(resolve(output, 'reference-lag-audit.md'), [
  '# Reference lag audit — AEC browser shadow v2', '',
  `Gate: **${referenceGate?.status ?? 'missing'}**.`, '',
  `- Raw endpoint drift: ${reference.rawEndpointDriftSamples ?? 'n/a'} samples.`,
  `- Corrected endpoint drift: ${reference.correctedEndpointDriftSamples ?? 'n/a'} samples.`,
  `- Corrected range: ${reference.correctedRangeSamples ?? 'n/a'} samples.`,
  `- Target lag: ${reference.targetLagSamples ?? 'n/a'} samples.`,
  `- Correction events: ${reference.correctionEvents?.length ?? 0}.`, '',
  '| Snapshot start frame | Raw lag | Corrected lag | Raw correlation | Corrected correlation |', '|---:|---:|---:|---:|---:|',
  ...(reference.snapshots ?? []).map(row => `| ${row.startFrame} | ${row.raw.lagSamples} | ${row.corrected.lagSamples} | ${row.raw.correlation.toFixed(6)} | ${row.corrected.correlation.toFixed(6)} |`),
].join('\n') + '\n')
console.log(JSON.stringify({ clock: clockGate?.status, reference: referenceGate?.status, rawEndpointDriftSamples: reference.rawEndpointDriftSamples, correctedEndpointDriftSamples: reference.correctedEndpointDriftSamples }, null, 2))
