const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')
const { registerSmartNetNative, SmartNetNativeBridge } = require('./smartnetNative.cjs')

function setup() {
  const app = new EventEmitter(), ipcMain = new EventEmitter(), children = [], ports = []
  let quits = 0
  app.quit = () => { quits++ }
  class Port extends EventEmitter {
    constructor() { super(); this.closed = false; this.messages = [] }
    close() { this.closed = true }
    start() {}
    postMessage(data) { this.messages.push(data) }
  }
  class MessageChannelMain {
    constructor() { this.port1 = new Port(); this.port2 = new Port(); ports.push(this.port1, this.port2) }
  }
  const utilityProcess = { fork(path, args, options) {
    const child = new EventEmitter()
    Object.assign(child, { path, args, options, messages: [], kills: 0 })
    child.postMessage = (data, transfer = []) => {
      child.messages.push({ data, transfer })
      if (data.type === 'dispose') queueMicrotask(() => child.emit('exit', 0))
    }
    child.kill = () => { child.kills++; child.emit('exit', 1); return true }
    children.push(child); return child
  } }
  const sender = new EventEmitter(), sent = []
  Object.assign(sender, { id: 7, mainFrame: {}, send: (...args) => sent.push(args), postMessage: (...args) => sent.push(args) })
  const event = { sender, trusted: true }, options = { app, ipcMain, MessageChannelMain, utilityProcess, assets: 'owned-assets', trusted: e => e.trusted === true }
  return { ...options, event, children, ports, sent, register() { registerSmartNetNative(options, { platform: 'win32', arch: 'x64', fileExists: () => true }) }, get quits() { return quits } }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('trusted bootstrap transfers the audio port to a utility; main has no hop handler', async () => {
  const s = setup(); s.register(); s.ipcMain.emit('smartnet-native-open', s.event, 'worker-1')
  const child = s.children[0]; child.emit('spawn')
  assert.deepEqual(child.args, ['owned-assets'])
  assert.equal(child.options.serviceName, 'TarnVeil SmartNet')
  assert.equal(child.messages[0].transfer[0], s.ports[0])
  assert.equal(s.ports[0].listenerCount('message'), 0)
  assert.deepEqual(s.sent[0], ['smartnet-native-port', { id: 'worker-1' }, [s.ports[1]]])
  s.ipcMain.emit('smartnet-native-close', s.event, 'worker-1'); await tick()
  assert.equal(child.messages.at(-1).data.type, 'dispose'); assert.equal(child.kills, 0)
})

test('untrusted or malformed opens cannot spawn helpers; two-worker limit and duplicate IDs remain enforced', async () => {
  const s = setup(); s.register()
  s.ipcMain.emit('smartnet-native-open', { ...s.event, trusted: false }, 'valid')
  for (const id of [null, '../escape', 'x'.repeat(65)]) s.ipcMain.emit('smartnet-native-open', s.event, id)
  assert.equal(s.children.length, 0)
  for (const id of ['one', 'two', 'one', 'three']) s.ipcMain.emit('smartnet-native-open', s.event, id)
  assert.equal(s.children.length, 2)
  assert.deepEqual(s.sent, [['smartnet-native-unavailable', 'one'], ['smartnet-native-unavailable', 'three']])
  s.ipcMain.emit('smartnet-native-close', { ...s.event, trusted: false }, 'one')
  assert.equal(s.children[0].messages.length, 0)
  s.event.sender.emit('destroyed'); await tick()
  assert(s.children.every(child => child.messages.at(-1).data.type === 'dispose'))
})

test('navigation closes owned utilities and app quit waits for cleanup even if close already started', async () => {
  const s = setup(); s.register(); s.ipcMain.emit('smartnet-native-open', s.event, 'one')
  s.event.sender.emit('did-start-navigation', {}, 'url', false, false)
  assert.equal(s.children[0].messages.length, 0)
  s.event.sender.emit('did-start-navigation', {}, 'url', false, true)
  let prevented = 0
  s.app.emit('before-quit', { preventDefault() { prevented++ } })
  assert.equal(prevented, 1); assert.equal(s.quits, 0)
  await tick(); assert.equal(s.quits, 1)
})

test('unexpected utility exit frees the owner slot and reports native unavailability', async () => {
  const s = setup(); s.register(); s.ipcMain.emit('smartnet-native-open', s.event, 'one')
  s.children[0].emit('exit', 1)
  assert.deepEqual(s.sent[0], ['smartnet-native-unavailable', 'one'])
  s.ipcMain.emit('smartnet-native-open', s.event, 'one'); assert.equal(s.children.length, 2)
  s.event.sender.emit('destroyed'); await tick()
})

test('failed port transfer closes both ends, reports fallback and disposes its utility', async () => {
  const s = setup(); s.register(); s.ipcMain.emit('smartnet-native-open', s.event, 'one')
  const child = s.children[0], post = child.postMessage
  child.postMessage = (data, transfer) => { if (data.type === 'attach') throw Error('Transfer failed'); post(data, transfer) }
  child.emit('spawn'); await tick()
  assert(s.ports.every(port => port.closed)); assert.deepEqual(s.sent[0], ['smartnet-native-unavailable', 'one'])
})

test('synchronous utility exit during disposal leaves no delayed kill scheduled', async () => {
  const s = setup(), bridge = new SmartNetNativeBridge(s.utilityProcess, 'assets', () => assert.fail('False failure'))
  s.children[0].postMessage = () => s.children[0].emit('exit', 0)
  await bridge.dispose(); assert.equal(bridge.killTimer, undefined)
})

test('utility runs packets on its transferred port and reaps its helper on port closure', () => {
  const processMock = new EventEmitter(), parentPort = new EventEmitter(), port = new EventEmitter()
  const sent = [], hosts = [], exits = []
  Object.assign(processMock, { argv: ['electron', 'utility.cjs', 'fixed-assets'], parentPort, exit: code => exits.push(code) })
  Object.assign(port, { start() {}, close() {}, postMessage: data => sent.push(data) })
  class Host {
    constructor(assets, failure) { this.assets = assets; this.failure = failure; this.child = new EventEmitter(); hosts.push(this) }
    request(bytes, reply) { reply(bytes) }
    dispose() { this.disposed = true; this.child.emit('exit', 0) }
    fail() { this.failure() }
  }
  vm.runInNewContext(readFileSync(join(__dirname, 'smartnetNativeUtility.cjs'), 'utf8'), { process: processMock, setTimeout, clearTimeout, require: () => ({ SmartNetNativeHost: Host }) })
  parentPort.emit('message', { data: { type: 'attach', assets: 'attacker' }, ports: [port] })
  assert.equal(hosts[0].assets, 'fixed-assets')
  const packet = new Uint8Array([1, 2, 3]); port.emit('message', { data: packet }); assert.equal(sent[0], packet)
  port.emit('close'); assert.equal(hosts[0].disposed, true); assert.deepEqual(exits, [0])
})
