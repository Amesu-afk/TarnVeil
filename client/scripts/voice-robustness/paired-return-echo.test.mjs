import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Paired}=await import('./paired-return-echo.ts')
const {LinearReturnEcho:Stable}=await import('./stable-return-echo.ts')
const {LinearReturnEcho:Accepted}=await import('./sender-return-echo.ts')
const noise=(n,seed,scale)=>Float32Array.from({length:n},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed/2**32-.5)*scale})
const energy=x=>x.reduce((s,v)=>s+v*v,0)
test('shadow legacy profile is byte-exact to the frozen accepted engine',()=>{
  const n=6*48000,r=noise(n,43,.1),s=noise(n,103,.003),x=new Float32Array(n),a=new Accepted(),b=new Stable({legacyLearning:true,disablePresence:true,disableDelayValidation:true}),ya=new Float32Array(480),yb=new Float32Array(480);s.fill(0,0,3*48000)
  for(let i=0;i<n;i++)x[i]=s[i]+(i>=3840?r[i-3840]*.24:0)+(i>=5040?r[i-5040]*.09:0)
  for(let at=0;at<n;at+=480){a.process(r.subarray(at,at+480),x.subarray(at,at+480),ya);b.process(r.subarray(at,at+480),x.subarray(at,at+480),yb);assert.deepEqual(yb,ya)}
})
test('both predictions release a disappeared return while strong speech continues',()=>{
  const n=8*48000,r=noise(n,31,.1),s=noise(n,73,.06),x=new Float32Array(n),y=new Float32Array(n),p=new Paired();s.fill(0,0,3*48000)
  for(let i=0;i<n;i++)x[i]=s[i]+(i>=3840&&i<4*48000?r[i-3840]*.3:0)
  for(let at=0;at<n;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  const after=6*48000,error=y.subarray(after).map((v,i)=>v-s[after+i]);assert.ok(energy(error)<energy(s.subarray(after))*1e-5);assert.equal(p.state,'active')
})
test('unrelated faint audio and reset preserve exact dry samples',()=>{
  const n=3*48000,r=noise(n,37,.1),x=noise(n,97,1e-6),p=new Paired(),out=new Float32Array(480)
  for(let cycle=0;cycle<2;cycle++){for(let at=0;at<n;at+=480){p.process(r.subarray(at,at+480),x.subarray(at,at+480),out);assert.deepEqual(out,x.subarray(at,at+480))}p.reset();assert.equal(p.delaySamples,null);assert.equal(p.switches,0)}
})
test('a colored linear return can be learned without erasing a later quiet voice',()=>{
  const n=10*48000,r=noise(n,41,.1),s=noise(n,101,.001),x=new Float32Array(n),e=new Float32Array(n),y=new Float32Array(n),p=new Paired();s.fill(0,0,6*48000)
  for(let i=0;i<n;i++){for(const [delay,gain]of [[3840,.24],[5040,.09],[6720,.04]])if(i>=delay)e[i]+=r[i-delay]*gain;x[i]=e[i]+s[i]}
  for(let at=0;at<n;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  const after=7*48000,error=y.subarray(after).map((v,i)=>v-s[after+i]);assert.ok(10*Math.log10(energy(e.subarray(after))/energy(error))>20);assert.equal(p.state,'active')
})
