import * as ort from 'onnxruntime-web/wasm'
import currentContract from '../../../smartnet-assets/smartnet-v54-clicks-v1.json'

export type NativeSmartNetEndpoint = { transport: 'port'; port: MessagePort } | { transport: 'fetch'; url: string }
export type SmartNetRuntimeSession = Pick<ort.InferenceSession, 'inputNames' | 'inputMetadata' | 'run' | 'release'> & { runtimeKind?: 'wasm' | 'native-cpu' }
const MAX_PACKET = 16 * 1024
const models = new Map([
  ['smartnet-v54-psa', { number: 0, hidden: 512, auxiliary: false, sha: '37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce' }],
  ['smartnet-v5-candidate', { number: 1, hidden: 513, auxiliary: false, sha: 'ddbd499da622d7017316407e7ab9fad310777b0338e7910c70ea3bfaa54b5b44' }],
  ['smartnet-v54-clicks-v1', { number: 2, hidden: currentContract.inputs.hidden[2], auxiliary: true, sha: currentContract.sha256 }],
])

export class NativeSmartNetTransport {
  private nextId = 0
  private readonly pending = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private closed = false
  constructor(private readonly endpoint: NativeSmartNetEndpoint) {
    if (endpoint.transport === 'port') {
      endpoint.port.onmessage = event => this.accept(event.data)
      endpoint.port.onmessageerror = () => this.close()
      endpoint.port.start()
    } else if (!/^http:\/\/smartnet\.localhost\/session\/[a-f0-9]{32}$/.test(endpoint.url)) throw Error('Invalid native endpoint')
  }
  private accept(data: unknown): void {
    if (!(data instanceof Uint8Array) || data.byteLength < 12 || data.byteLength > MAX_PACKET) { this.close(); return }
    const header = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const id = header.getUint32(0, true), state = this.pending.get(id)
    if (!state || header.getUint32(8, true) !== data.byteLength - 12) { this.close(); return }
    clearTimeout(state.timer); this.pending.delete(id)
    if (header.getUint32(4, true) !== 0) state.reject(Error('Native inference unavailable'))
    else state.resolve(data.subarray(12))
  }
  request(operation: number, body: Uint8Array, reusable?: Uint8Array): Promise<{ id: number; bytes: Uint8Array }> {
    if (this.closed || this.pending.size >= 2 || body.byteLength > MAX_PACKET - 12) return Promise.reject(Error('Native request queue unavailable'))
    const id = ++this.nextId
    if (id > 0xffffffff) { this.close(); return Promise.reject(Error('Native request clock exhausted')) }
    const packet = reusable ?? new Uint8Array(12 + body.byteLength)
    const header = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
    header.setUint32(0, id, true); header.setUint32(4, operation, true); header.setUint32(8, body.byteLength, true)
    if (!reusable) packet.set(body, 12)
    // Leave time within the worker's 20 s startup budget for the WASM fallback.
    const timeout = operation === 1 ? 3_000 : 500
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(), timeout)
      this.pending.set(id, { resolve: bytes => resolve({ id, bytes }), reject, timer })
      if (this.endpoint.transport === 'port') {
        try { this.endpoint.port.postMessage(packet) } catch { this.close() }
      } else {
        const endpoint = this.endpoint
        void fetch(endpoint.url, { method: 'POST', body: packet as Uint8Array<ArrayBuffer>, credentials: 'omit', headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(timeout) })
          .then(async response => { if (!response.ok) throw Error('Native request failed'); this.accept(new Uint8Array(await response.arrayBuffer())) })
          .catch(() => this.close())
      }
    })
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.endpoint.transport === 'port') this.endpoint.port.close()
    for (const state of this.pending.values()) { clearTimeout(state.timer); state.reject(Error('Native transport closed')) }
    this.pending.clear()
  }
}

class NativeSession implements SmartNetRuntimeSession {
  readonly runtimeKind = 'native-cpu' as const
  readonly inputNames = ['spectrum', 'fine_spectrum', 'hidden', 'previous_log_magnitude']
  readonly inputMetadata: ort.InferenceSession.ValueMetadata[]
  private readonly packet: Uint8Array<ArrayBuffer>
  private readonly values: Float32Array<ArrayBuffer>
  private running = false
  private released = false
  constructor(private readonly transport: NativeSmartNetTransport, private readonly sessionId: number, private readonly hidden: number, private readonly auxiliary: boolean) {
    this.inputMetadata = [ [1,1,513,2], [1,1,2,257,2], [1,1,hidden], [1,513] ].map(shape => ({ name: '', isTensor: true, type: 'float32', shape }))
    this.packet = new Uint8Array(16 + 4 * (2054 + hidden + 513))
    new DataView(this.packet.buffer).setUint32(12, sessionId, true)
    this.values = new Float32Array(this.packet.buffer, 16)
  }
  async run(feeds: ort.InferenceSession.FeedsType): Promise<ort.InferenceSession.ReturnType> {
    if (this.running || this.released) throw Error('Native session unavailable')
    let at = 0
    for (const [name, length] of [['spectrum',1026],['fine_spectrum',1028],['hidden',this.hidden],['previous_log_magnitude',513]] as const) {
      const tensor = feeds[name]
      if (!tensor || !(tensor.data instanceof Float32Array) || tensor.data.length !== length || tensor.data.some(x => !Number.isFinite(x))) throw Error('Invalid native tensor')
      this.values.set(tensor.data, at); at += length
    }
    this.running = true
    try {
      const { bytes } = await this.transport.request(2, this.packet.subarray(12), this.packet)
      if (bytes.byteLength !== 4 * (1028 + this.hidden + 513 + (this.auxiliary ? 3 : 0))) throw Error('Invalid native output size')
      const values = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
      if (values.some(x => !Number.isFinite(x))) throw Error('Invalid native output value')
      const h = 1028 + this.hidden
      const p = h + 513
      return { enhanced: new ort.Tensor('float32', values.subarray(0,1028), [1,1,2,257,2]), hidden_out: new ort.Tensor('float32', values.subarray(1028,h), [1,1,this.hidden]), log_magnitude_out: new ort.Tensor('float32', values.subarray(h,p), [1,513]),
        ...(this.auxiliary ? { auxiliary_logits: new ort.Tensor('float32', values.subarray(p), [1,1,3]) } : {}) }
    } finally { this.running = false }
  }
  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    const body = new Uint8Array(4); new DataView(body.buffer).setUint32(0,this.sessionId,true)
    await this.transport.request(3,body)
  }
}

export async function createNativeSmartNetSession(transport: NativeSmartNetTransport, modelUrl: string): Promise<SmartNetRuntimeSession | null> {
  let name = modelUrl.split('/').at(-1)?.replace(/\.onnx$/, '')
  if (name === 'quality-v5') name = 'smartnet-v5-candidate'
  const model = name ? models.get(name) : undefined
  if (!model) return null
  const body = new Uint8Array(4); new DataView(body.buffer).setUint32(0,model.number,true)
  const { id, bytes } = await transport.request(1,body)
  const info = JSON.parse(new TextDecoder().decode(bytes))
  if (info.sessionId !== id || info.modelSha256 !== model.sha || info.hiddenSize !== model.hidden || info.provider !== 'CPUExecutionProvider'
    || (model.auxiliary && info.auxiliaryOutputs !== 3)) { transport.close(); throw Error('Native model identity mismatch') }
  return new NativeSession(transport,id,model.hidden,model.auxiliary)
}
