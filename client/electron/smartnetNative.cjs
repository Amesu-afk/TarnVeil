const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { existsSync } = require('node:fs')

const MAX_PACKET = 16 * 1024
// Runs in a utility process: both the binary pipe and the audio worker's port
// stay off the main event loop. The same helper, protocol and model are used.
class SmartNetNativeHost {
  constructor(assets, onFailure, spawnProcess = spawn) {
    this.pending = new Map()
    this.buffer = Buffer.alloc(0)
    this.disposed = false
    this.onFailure = onFailure
    this.child = spawnProcess(join(assets, 'tarnveil-smartnet-native.exe'), [assets], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    this.child.stdout.on('data', data => this.accept(data))
    this.child.on('error', () => this.fail())
    this.child.on('exit', () => this.fail())
    this.child.stdin.on('error', () => this.fail())
  }
  request(packet, reply) {
    if (this.disposed || !(packet instanceof Uint8Array) || packet.byteLength < 12 || packet.byteLength > MAX_PACKET) throw Error('Invalid native packet')
    const bytes = Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength)
    const id = bytes.readUInt32LE(0)
    if (!id || bytes.readUInt32LE(8) !== bytes.length - 12 || this.pending.has(id) || this.pending.size >= 2) throw Error('Invalid native request state')
    const timer = setTimeout(() => this.fail(), 20_000)
    this.pending.set(id, { reply, timer })
    this.child.stdin.write(bytes)
  }
  accept(data) {
    if (this.disposed) return
    if (this.buffer.length + data.length > MAX_PACKET * 3) return this.fail()
    this.buffer = Buffer.concat([this.buffer, data])
    while (this.buffer.length >= 12) {
      const size = this.buffer.readUInt32LE(8)
      if (size > MAX_PACKET - 12) return this.fail()
      if (this.buffer.length < size + 12) break
      const id = this.buffer.readUInt32LE(0), pending = this.pending.get(id)
      if (!pending) return this.fail()
      const result = new Uint8Array(this.buffer.subarray(0, 12 + size))
      this.buffer = this.buffer.subarray(12 + size)
      this.pending.delete(id); clearTimeout(pending.timer)
      pending.reply(result)
    }
  }
  fail() {
    if (this.disposed) return
    this.dispose(); this.onFailure?.()
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const pending of this.pending.values()) clearTimeout(pending.timer)
    this.pending.clear(); this.buffer = Buffer.alloc(0)
    this.child.stdin.destroy(); this.child.kill()
  }
}

class SmartNetNativeBridge {
  constructor(utilityProcess, assets, onFailure, onClosed) {
    this.disposed = false
    this.finished = false
    this.port = null
    this.closed = new Promise(resolve => { this.resolveClosed = resolve })
    this.onClosed = onClosed
    this.onFailure = onFailure
    this.utility = utilityProcess.fork(join(__dirname, 'smartnetNativeUtility.cjs'), [assets], { stdio: 'ignore', serviceName: 'TarnVeil SmartNet' })
    this.utility.once('error', () => this.fail())
    this.utility.once('exit', () => {
      const failed = !this.disposed
      this.disposed = true
      this.finish()
      if (failed) onFailure()
    })
  }
  attach(port, onReady) {
    this.port = port
    this.utility.once('spawn', () => {
      if (this.disposed) return
      try {
        this.utility.postMessage({ type: 'attach' }, [port])
        this.port = null // Ownership moved directly to the utility process.
        onReady()
      } catch { this.fail() }
    })
  }
  fail() {
    if (this.disposed) return
    void this.dispose(); this.onFailure()
  }
  finish() {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.killTimer)
    this.port?.close(); this.port = null
    this.resolveClosed()
    this.onClosed?.()
  }
  dispose() {
    if (!this.disposed) {
      this.disposed = true
      this.port?.close(); this.port = null
      try { this.utility.postMessage({ type: 'dispose' }) } catch { /* Already exited. */ }
      // Let the utility close its pipe and reap the helper before app shutdown.
      // Killing a stuck utility also closes stdin; the helper exits on EOF.
      if (!this.finished) {
        this.killTimer = setTimeout(() => { try { this.utility.kill() } catch { /* Already exited. */ } finally { this.finish() } }, 1000)
        this.killTimer.unref?.()
      }
    }
    return this.closed
  }
}

function registerSmartNetNative({ app, ipcMain, MessageChannelMain, utilityProcess, assets, trusted }, { platform = process.platform, arch = process.arch, fileExists = existsSync } = {}) {
  const owners = new Map(), bridges = new Set()
  const available = platform === 'win32' && arch === 'x64' && typeof utilityProcess?.fork === 'function' && ['tarnveil-smartnet-native.exe', 'onnxruntime.dll', 'smartnet-v54-psa.onnx'].every(f => fileExists(join(assets, f)))
  const dispose = (senderId, id) => { const owner = owners.get(senderId); const entry = owner?.get(id); if (!entry) return; owner.delete(id); void entry.bridge.dispose() }
  ipcMain.on('smartnet-native-open', (event, id) => {
    if (!trusted(event) || typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) return
    const senderId=event.sender.id
    let owner = owners.get(senderId)
    if (!owner) {
      owner = new Map(); owners.set(senderId, owner)
      const close = () => { for (const key of [...owner.keys()]) dispose(senderId, key) }
      event.sender.once('destroyed', () => { close(); owners.delete(senderId) })
      event.sender.on('did-start-navigation', (_e, _url, _inPlace, main) => { if (main) close() })
    }
    if (!available || owner.has(id) || owner.size >= 2) { event.sender.send('smartnet-native-unavailable', id); return }
    const { port1, port2 } = new MessageChannelMain()
    let bridge
    try {
      bridge = new SmartNetNativeBridge(utilityProcess, assets, () => {
        port2.close()
        dispose(senderId, id)
        try { event.sender.send('smartnet-native-unavailable', id) } catch { /* Owner closed. */ }
      }, () => { bridges.delete(bridge); if (owner.get(id)?.bridge === bridge) owner.delete(id) })
      bridges.add(bridge); owner.set(id, {bridge})
      bridge.attach(port1, () => {
        try { event.sender.postMessage('smartnet-native-port', {id}, [port2]) } catch { port2.close(); dispose(senderId, id) }
      })
    } catch { port1.close(); port2.close(); event.sender.send('smartnet-native-unavailable', id) }
  })
  ipcMain.on('smartnet-native-close', (event,id) => { if(trusted(event)&&typeof id==='string')dispose(event.sender.id,id) })
  let quitting = false
  app.on('before-quit', event => {
    if (quitting || !bridges.size) return
    event.preventDefault(); quitting = true; owners.clear()
    void Promise.allSettled([...bridges].map(bridge => bridge.dispose())).finally(() => app.quit())
  })
}
module.exports = { SmartNetNativeHost, SmartNetNativeBridge, registerSmartNetNative }
