import { describe, expect, it, vi } from 'vitest'
import { readAnalyserRms } from './analyserRms'

describe('full precision analyser level', () => {
  it('preserves quiet levels and reuses storage without reading byte-quantized data', () => {
    const received: Float32Array[] = []
    const analyser = { fftSize: 512, getByteTimeDomainData: vi.fn(), getFloatTimeDomainData: (out: Float32Array) => {
      received.push(out); for (let i = 0; i < out.length; i++) out[i] = i % 2 ? -.001 : .001
    } }
    expect(readAnalyserRms(analyser as unknown as AnalyserNode)).toBeCloseTo(.001, 9)
    readAnalyserRms(analyser as unknown as AnalyserNode)
    expect(received[0]).toBe(received[1])
    analyser.fftSize = 1024
    expect(readAnalyserRms(analyser as unknown as AnalyserNode)).toBeCloseTo(.001, 9)
    expect(received[2]).not.toBe(received[1])
    expect(analyser.getByteTimeDomainData).not.toHaveBeenCalled()
  })
})
