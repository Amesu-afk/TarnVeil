// Experimental, deliberately not imported by the application.
// One instance per received participant. The reference is the actual locally
// transmitted PCM, on the same clock as the incoming PCM, not a voice identity.
export class ReturnEchoPrototype {
  constructor(module) {
    this.module = module
    this.engine = new module.AEC3(48000, 1, 1)
    this.state = 'active'
    this.output = new Float32Array(480)
  }

  process(reference, incoming, output = this.output) {
    if (this.state === 'disposed') throw new Error('Echo processor disposed')
    for (const block of [reference, incoming, output]) {
      if (!(block instanceof Float32Array) || block.length !== 480) throw new Error('Expected mono 48kHz / 10ms blocks')
    }
    if (!reference.every(Number.isFinite) || !incoming.every(Number.isFinite)) throw new Error('Invalid audio input')
    if (this.state === 'failed') { output.set(incoming); return output }
    try {
      this.engine.analyze([reference])
      if (this.engine.processSize([incoming]) !== 480) throw new Error('Unexpected AEC frame size')
      this.engine.process([output], [incoming])
      if (!output.every(Number.isFinite) || output.some(x => Math.abs(x) > 4)) throw new Error('Invalid AEC output')
    } catch (error) {
      // A failed experiment must not silence the other speaker or poison a call.
      this.state = 'failed'
      this.failure = String(error)
      output.set(incoming)
    }
    return output
  }

  reset() {
    if (this.state === 'disposed') throw new Error('Echo processor disposed')
    this.engine.free()
    this.engine = new this.module.AEC3(48000, 1, 1)
    this.state = 'active'
    this.failure = undefined
    this.output.fill(0)
  }

  dispose() {
    if (this.state === 'disposed') return
    this.engine.free()
    this.state = 'disposed'
    this.output.fill(0)
  }
}
