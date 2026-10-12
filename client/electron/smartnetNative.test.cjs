const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { SmartNetNativeHost } = require('./smartnetNative.cjs')

function setup() {
  const child = new EventEmitter(), stdin = new EventEmitter(), stdout = new EventEmitter()
  const written=[]; let killed=0,failed=0
  stdin.write=b=>written.push(Buffer.from(b));stdin.destroy=()=>{}
  Object.assign(child,{stdin,stdout,kill:()=>killed++})
  const host=new SmartNetNativeHost('assets',()=>failed++,()=>child)
  return { host,child,written,get killed(){return killed},get failed(){return failed} }
}
function packet(id,size=4){const p=Buffer.alloc(12+size);p.writeUInt32LE(id,0);p.writeUInt32LE(1,4);p.writeUInt32LE(size,8);return p}
test('native pipe handles fragmented and coalesced binary replies by request ID',()=>{
  const s=setup(),replies=[]
  try {
    s.host.request(packet(1),b=>replies.push(b));s.host.request(packet(2),b=>replies.push(b))
    const reply=Buffer.concat([packet(1),packet(2)])
    s.child.stdout.emit('data',reply.subarray(0,7));assert.equal(replies.length,0)
    s.child.stdout.emit('data',reply.subarray(7));assert.equal(replies.length,2)
    assert.deepEqual(s.written,[packet(1),packet(2)]);assert.equal(s.host.pending.size,0)
  } finally {s.host.dispose()}
})
test('native request queue is bounded and duplicate IDs are rejected',()=>{
  const s=setup()
  try {s.host.request(packet(1),()=>{});assert.throws(()=>s.host.request(packet(1),()=>{}));s.host.request(packet(2),()=>{});assert.throws(()=>s.host.request(packet(3),()=>{}));assert.equal(s.written.length,2)}finally{s.host.dispose()}
})
test('unknown reply and oversized declared payload fail closed and kill the helper once',()=>{
  for(const malformed of [packet(99),Buffer.from([1,0,0,0,0,0,0,0,255,255,255,127])]){
    const s=setup();s.host.request(packet(1),()=>assert.fail('Bad reply delivered'))
    s.child.stdout.emit('data',malformed);s.child.emit('exit',1);s.host.dispose()
    assert.equal(s.failed,1);assert.equal(s.killed,1);assert.equal(s.host.pending.size,0)
  }
})
test('child exit and explicit disposal clear pending work without keeping timers alive',()=>{
  const s=setup();s.host.request(packet(1),()=>assert.fail('Exited helper replied'));s.child.emit('exit',1)
  assert.equal(s.failed,1);assert.equal(s.host.pending.size,0);assert.throws(()=>s.host.request(packet(2),()=>{}));s.host.dispose();assert.equal(s.killed,1)
})
