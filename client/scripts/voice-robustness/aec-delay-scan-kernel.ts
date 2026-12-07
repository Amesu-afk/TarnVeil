// Generated research-only WebAssembly coarse delay-scan kernel.
// Source: aec-delay-scan-kernel.as.ts; regenerate with generate-aec-kernel.mjs.
const WASM_BASE64 = "AGFzbQEAAAABHgZgAX8Bf2AAAX9gAn9/AX9gBH9/f38AYAAAYAABfAINAQNlbnYFYWJvcnQAAwMIBwIABAABAQUFAwEAAQYcBH8BQQALfwFBAAt/AUEAC3wBRAAAAAAAAAAACwdCBRByZWZlcmVuY2VBZGRyZXNzAAUPaW5jb21pbmdBZGRyZXNzAAYHZ2V0R2FpbgAHBnJlZmluZQAEBm1lbW9yeQIACAEDDAEICogFB8YBAQV/IABB7P///wNLBEBBkAlB0AlB1gBBHhAAAAsgAEEQaiIDQfz///8DSwRAQZAJQdAJQSFBHRAAAAsjAEEEaiICIANBE2pBcHFBBGsiA2oiBD8AIgVBEHRBD2pBcHEiBksEQCAFIAQgBmtB//8DakGAgHxxQRB2IgYgBSAGShtAAEEASARAIAZAAEEASARAAAsLCyMAIAQkACADNgIAIAJBBGsiA0EANgIEIANBADYCCCADIAE2AgwgAyAANgIQIAJBEGoLcQECf0EMQQQQASIBRQRAQQxBAxABIQELIAFBADYCACABQQA2AgQgAUEANgIIIABB/////wBLBEBBoAhB0AhBE0E5EAAACyAAQQJ0IgBBARABIgJBACAA/AsAIAEgAjYCACABIAI2AgQgASAANgIIIAELFgBB/AkkAEGw4gMQAiQBQYAgEAIkAgufAgIFfwV8IABBMGohBANAIAFBgCBIBEAgCiMCKAIEIAFBAnRqKgIAuyIHIAeioCEKIAFBAmohAQwBCwtEAAAAAAAAAAAkAyAAIgFBMGsiAkEAIAJBAE4bIQIDQCACIABBMGpMBEBEAAAAAAAAAAAhCEQAAAAAAAAAACEJIAQgAmshBUEAIQMDQCADQYAgSARAIAgjASgCBCADIAVqQQJ0aioCALsiByMCKAIEIANBAnRqKgIAu6KgIQggCSAHIAeioCEJIANBAmohAwwBCwsgBiAImSAJIAqin0QjQpIMoZzHO6WjIgdjBEAgByEGIAggCUQjQpIMoZzHO6WjJAMgAiEBCyACQQFqIQIMAQsLIAFBfyAGRM3MzMzMzOQ/ZBsLBwAjASgCAAsHACMCKAIACwQAIwMLC9kBCABBjAgLASwAQZgICyMCAAAAHAAAAEkAbgB2AGEAbABpAGQAIABsAGUAbgBnAHQAaABBvAgLATwAQcgICy0CAAAAJgAAAH4AbABpAGIALwBhAHIAcgBhAHkAYgB1AGYAZgBlAHIALgB0AHMAQfwICwE8AEGICQsvAgAAACgAAABBAGwAbABvAGMAYQB0AGkAbwBuACAAdABvAG8AIABsAGEAcgBnAGUAQbwJCwE8AEHICQslAgAAAB4AAAB+AGwAaQBiAC8AcgB0AC8AcwB0AHUAYgAuAHQAcw=="

const module = new WebAssembly.Module(Uint8Array.from(atob(WASM_BASE64), c => c.charCodeAt(0)))

interface DelayScanExports {
  memory: WebAssembly.Memory
  referenceAddress(): number
  incomingAddress(): number
  getGain(): number
  refine(coarse: number): number
}

export class DelayScanKernel {
  private readonly exports: DelayScanExports
  readonly reference: Float32Array
  readonly incoming: Float32Array
  constructor() {
    const instance = new WebAssembly.Instance(module, { env: { abort(message: number, file: number, line: number, column: number): never { throw new Error(`AEC delay-scan kernel abort at ${line}:${column}`) } } })
    this.exports = instance.exports as unknown as DelayScanExports
    const memory = this.exports.memory.buffer
    this.reference = new Float32Array(memory, this.exports.referenceAddress(), 4096 + 57648)
    this.incoming = new Float32Array(memory, this.exports.incomingAddress(), 4096)
  }
  refine(coarse: number): number { return this.exports.refine(coarse) }
  get gain(): number { return this.exports.getGain() }
}
