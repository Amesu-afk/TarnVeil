import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SilenceSafeReturnEcho}=await import('./silence-safe-return-echo.ts')
const {LinearReturnEcho}=await import('./linear-return-echo.ts')
const noise=(n,seed,scale)=>Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/2**32-.5)*scale})
test('learned return cannot synthesize old echo after the incoming track becomes zero',()=>{
  const reference=noise(4*48000,29,.1),input=reference.map(v=>v*.3),safe=new SilenceSafeReturnEcho(),original=new LinearReturnEcho(),out=new Float32Array(480),old=new Float32Array(480)
  input.fill(0,3*48000);let originalResidue=0
  for(let at=0;at<input.length;at+=480){
    const r=reference.subarray(at,at+480),x=input.subarray(at,at+480);safe.process(r,x,out);original.process(r,x,old)
    if(at>=3*48000){assert.ok(out.every(v=>v===0));originalResidue+=old.reduce((s,v)=>s+v*v,0)}
  }
  assert.ok(originalResidue>1e-5,'Regression fixture must exercise the old phantom return')
  assert.notEqual(safe.delaySamples,null);assert.equal(safe.state,'active');safe.reset();assert.equal(safe.silentBlocks,0);assert.equal(safe.delaySamples,null)
})
test('arbitrarily quiet nonzero speech keeps exactly the original filter behavior',()=>{
  const r=noise(2*48000,7,.1),x=noise(r.length,91,1e-8),safe=new SilenceSafeReturnEcho(),original=new LinearReturnEcho(),out=new Float32Array(480),expected=new Float32Array(480)
  for(let at=0;at<x.length;at+=480){safe.process(r.subarray(at,at+480),x.subarray(at,at+480),out);original.process(r.subarray(at,at+480),x.subarray(at,at+480),expected);assert.deepEqual(out,expected)}
  assert.equal(safe.silentBlocks,0)
})
