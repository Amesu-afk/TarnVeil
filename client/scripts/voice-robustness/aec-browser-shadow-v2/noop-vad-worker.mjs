// Parity-arm only: deterministic disable of the optional Silero worker.
// The production pause gate and SmartNet auxiliary speech head remain enabled.
self.onmessage = event => {
  if (event.data?.type === 'init') self.postMessage({ type: 'failure', reason: 'parity-arm-optional-vad-disabled' })
}
