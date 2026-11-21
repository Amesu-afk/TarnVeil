import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Stable}=await import('./stable-return-echo.ts')
const {ReturnPresence}=await import('./return-presence.ts')
const noise=(n,seed,scale)=>Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/2**32-.5)*scale})
const energy=x=>x.reduce((s,v)=>s+v*v,0)
test('known return can disappear and resume without treating uncertain speech as a new return',()=>{
  const p=new ReturnPresence();for(let i=0;i<16;i++)p.update(1,1,1);assert.equal(p.absent,false)
  for(let i=0;i<16;i++)p.update(0,1,.1);assert.equal(p.absent,true)
  for(let i=0;i<20;i++)p.update(i%2?5:-5,1,100);assert.equal(p.absent,true)
  for(let i=0;i<16;i++)p.update(1,1,1);assert.equal(p.absent,false)
  p.reset();assert.equal(p.absent,false);assert.equal(p.gain,1)
})
test('disappeared echo is released quickly while quiet independent speech continues',()=>{
  const n=7*48000,r=noise(n,31,.1),s=noise(n,73,.01),x=new Float32Array(n),p=new Stable(),y=new Float32Array(n)
  s.fill(0,0,3*48000)
  for(let i=0;i<n;i++)x[i]=s[i]+(i>=3840&&i<4*48000?r[i-3840]*.3:0)
  for(let at=0;at<n;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  const after=Math.floor(4.5*48000),error=y.subarray(after).map((v,i)=>v-s[after+i])
  assert.ok(energy(error)<energy(s.subarray(after))*1e-5);assert.ok(p.absenceBlocks>100);assert.equal(p.state,'active')
})
test('sustained strong speech releases an absent return with the long evidence window',()=>{
  const n=8*48000,r=noise(n,37,.1),s=noise(n,97,.06),x=new Float32Array(n),p=new Stable(),y=new Float32Array(n)
  s.fill(0,0,3*48000)
  for(let i=0;i<n;i++)x[i]=s[i]+(i>=3840&&i<4*48000?r[i-3840]*.3:0)
  for(let at=0;at<n;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  const after=Math.floor(5.5*48000),error=y.subarray(after).map((v,i)=>v-s[after+i])
  assert.ok(energy(error)<energy(s.subarray(after))*1e-5);assert.ok(p.absenceBlocks>100)
})
test('validated delay changes are still acquired after a real path step',()=>{
  const n=7*48000,r=noise(n,19,.1),x=new Float32Array(n),y=new Float32Array(n),p=new Stable()
  for(let i=0;i<n;i++){const d=i<3*48000?3840:5760;x[i]=i>=d?r[i-d]*.3:0}
  for(let at=0;at<n;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  assert.equal(p.delaySamples,5744);assert.ok(energy(y.subarray(5*48000))<energy(x.subarray(5*48000))*.001)
})
test('new source generation cannot inherit an absent path or previous audio',()=>{
  const p=new Stable(),r=noise(3*48000,41,.05),x=noise(r.length,79,1e-7),y=new Float32Array(480)
  for(let at=0;at<x.length;at+=480){p.process(r.subarray(at,at+480),x.subarray(at,at+480),y);assert.deepEqual(y,x.subarray(at,at+480))}
  p.reset();assert.equal(p.delaySamples,null);assert.equal(p.absenceBlocks,0);assert.equal(p.rejectedDelayMoves,0)
})
test('sparse reference energy is not counted as independent absence evidence',()=>{
  const p=new ReturnPresence()
  for(let i=0;i<64;i++){const power=i%16<2?1:1e-6;p.update(0,power,power*.1)}
  assert.equal(p.absent,false)
  for(let i=0;i<16;i++)p.update(0,1,.1)
  assert.equal(p.absent,true)
  for(let i=0;i<16;i++)p.update(.25,1,.0625)
  assert.equal(p.absent,false,'A quieter real return must recover')
})
test('a short foreground cancellation cannot declare the return absent',()=>{
  const p=new ReturnPresence();for(let i=0;i<128;i++)p.update(1,1,1)
  for(let i=0;i<20;i++)p.update(0,1,10)
  assert.equal(p.absent,false)
  for(let i=0;i<128;i++)p.update(0,1,10)
  assert.equal(p.absent,true,'Sustained strong foreground still permits eventual release')
})
test('an unlearned path is never treated as a confirmed disappearance',()=>{
  const n=6*48000,r=noise(n,59,.1),s=noise(n,127,.02),x=new Float32Array(n),a=new Stable(),b=new Stable({disablePresence:true}),ya=new Float32Array(480),yb=new Float32Array(480)
  for(let i=0;i<n;i++)x[i]=s[i]+(i>=3840?r[i-3840]*(i<3*48000?.3:-.3):0)
  for(let at=0;at<n;at+=480){a.process(r.subarray(at,at+480),x.subarray(at,at+480),ya);b.process(r.subarray(at,at+480),x.subarray(at,at+480),yb);assert.deepEqual(ya,yb)}
  assert.notEqual(a.delaySamples,null);assert.equal(a.reliableReturn,false);assert.equal(a.returnAbsent,false)
})
