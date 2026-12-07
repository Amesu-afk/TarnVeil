// Explicit, bounded development captures. No microphone recording is enabled by
// default; Worker/Worklet callers also guard requests with import.meta.env.DEV.
export const SMARTNET_DIAGNOSTIC_MAX_BLOCKS = 4000

export interface SmartNetDiagnosticRequest { id: string; maxBlocks: number }

export function readSmartNetDiagnosticRequest(data: { id?: unknown; maxBlocks?: unknown }): SmartNetDiagnosticRequest | null {
  if (typeof data.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(data.id)
    || typeof data.maxBlocks !== 'number' || !Number.isSafeInteger(data.maxBlocks)
    || data.maxBlocks < 1 || data.maxBlocks > SMARTNET_DIAGNOSTIC_MAX_BLOCKS) return null
  return { id: data.id, maxBlocks: data.maxBlocks }
}

export interface SmartNetDiagnosticTiming {
  sequence: number
  generation: number
  startSample: number
  receivedMs: number
  startedMs: number
  analyzeMs: number
  inferenceMs: number
  postprocessMs: number
  totalMs: number
  hiddenTailBefore: number
  hiddenTailAfter: number
  speechProbability?: number
  transientProbability?: number
  interfererProbability?: number
}
