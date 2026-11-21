import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:SenderReturnEcho}=await import('./sender-return-echo.ts')
const {LinearReturnEcho}=await import('./linear-return-echo.ts')
const noise=(n,seed,scale)=>Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/2**32-.5)*scale})
test('quiet independent speech below4percent still freezes an established exact return',()=>{
  const n=6*48000,r=noise(n,17,.1),s=noise(n,91,.001),x=new Float32Array(n),out=new Float32Array(480),p=new SenderReturnEcho(),old=new LinearReturnEcho()
  s.fill(0,0,3*48000);for(let i=3840;i<n;i++)x[i]=r[i-3840]*.3+s[i]
  let atStart=0,oldStart=0,error=0,oldError=0
  for(let at=0;at<n;at+=480){p.process(r.subarray(at,at+480),x.subarray(at,at+480),out);if(at>=3*48000)for(let i=0;i<480;i++)error+=(out[i]-s[at+i])**2
    old.process(r.subarray(at,at+480),x.subarray(at,at+480),out);if(at>=3*48000)for(let i=0;i<480;i++)oldError+=(out[i]-s[at+i])**2
    if(at===3*48000-480){atStart=p.updates;oldStart=old.updates}
  }
  assert.equal(p.updates,atStart);assert.ok(old.updates>oldStart+50,'Fixture must exercise the old quiet-speech adaptation');assert.ok(error<oldError*.01);assert.ok(p.growthFreezes>50)
})
test('unrelated quiet input remains bit-exact and source reset discards learned state',()=>{
  const p=new SenderReturnEcho(),r=noise(3*48000,31,.05),x=noise(r.length,73,.000001),out=new Float32Array(480)
  for(let at=0;at<x.length;at+=480){p.process(r.subarray(at,at+480),x.subarray(at,at+480),out);assert.deepEqual(out,x.subarray(at,at+480))}
  p.reset();assert.equal(p.delaySamples,null);assert.equal(p.growthFreezes,0)
})
