const { SmartNetNativeHost } = require('./smartnetNative.cjs')

const assets = process.argv[2]
let host, port, closing = false
const startupTimer = setTimeout(close, 3000)

function close() {
  if (closing) return
  closing = true; clearTimeout(startupTimer)
  port?.close()
  if (!host) { process.exit(0); return }
  const exitTimer = setTimeout(() => process.exit(0), 500)
  host.child.once('exit', () => { clearTimeout(exitTimer); process.exit(0) })
  host.dispose()
}

// The asset path is a main-process argument, never supplied by the renderer.
// Audio requests/replies travel through the transferred port without a main
// process callback for each hop.
process.parentPort.on('message', ({ data, ports }) => {
  if (data?.type === 'dispose') { close(); return }
  if (closing || host || data?.type !== 'attach' || ports?.length !== 1 || !assets) { close(); return }
  clearTimeout(startupTimer); port = ports[0]
  try {
    host = new SmartNetNativeHost(assets, () => {
      try { port.postMessage({ type: 'native-error' }) } catch { /* Worker closed. */ }
      close()
    })
    port.on('message', ({ data: packet }) => {
      try { host.request(packet, result => { if (!host.disposed) port.postMessage(result) }) } catch { host.fail() }
    })
    port.on('close', close); port.start()
  } catch { close() }
})
process.on('SIGTERM', close)
