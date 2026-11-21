import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {ReturnEchoPrototype} from './return-echo.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {ReferenceEvidence}=await import('./reference-evidence.ts')
function random(seed){return ()=>{seed=(Math.imul(seed,1664525)+1013904223)|0;return ((seed>>>0)/2147483648)-1}}
function feed(gate,{echo=false,scale=.02,frames=500}){
  const ref=random(7),other=random(991),ring=new Float32Array(5760),x=new Float32Array(480),y=new Float32Array(480)
  let cursor=0,active=0
  for(let block=0;block<frames;block++){
    for(let i=0;i<480;i++){
      x[i]=ref()*scale;const delayed=ring[cursor];ring[cursor]=x[i];cursor=(cursor+1)%ring.length
      y[i]=echo?delayed*.2:other()*scale
    }
    if(gate.update(x,y))active++
  }
  return active
}
test('matches delayed waveforms at ordinary and quiet levels without voice enrollment',()=>{
  for(const scale of [.1,.002,.0001]){
    const gate=new ReferenceEvidence();assert.ok(feed(gate,{echo:true,scale})>200)
    assert.ok(Math.abs(gate.delayMs-120)<1)
  }
})
test('keeps unrelated signals untouched and discards matching history on reset',()=>{
  const gate=new ReferenceEvidence();assert.equal(feed(gate,{echo:false}),0)
  assert.ok(feed(gate,{echo:true})>200);gate.reset()
  assert.equal(gate.active,false);assert.equal(gate.delayMs,null)
  assert.equal(feed(gate,{echo:false}),0)
})
test('engine failure bypasses corrupt output, stays bypassed and can reset for a new stream',()=>{
  let freed=0,created=0
  class Engine{
    constructor(){created++}
    analyze(){}
    processSize(){return 480}
    process([out]){out.fill(NaN)}
    free(){freed++}
  }
  const p=new ReturnEchoPrototype({AEC3:Engine}),ref=new Float32Array(480),x=new Float32Array(480).fill(.01)
  assert.deepEqual(p.process(ref,x),x);assert.equal(p.state,'failed')
  assert.deepEqual(p.process(ref,x),x);p.reset();assert.equal(p.state,'active');assert.equal(created,2)
  p.dispose();p.dispose();assert.equal(freed,2);assert.throws(()=>p.process(ref,x),/disposed/)
})
